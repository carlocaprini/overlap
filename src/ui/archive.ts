interface Checkpoint {
  manifest: string;
  pages: number;
  next: number;
}
interface ArchivePage {
  manifest: string;
  pages: number;
  envelope: string;
}
type Part = (
  action: string,
  input: Record<string, unknown>,
) => Promise<ArchivePage>;

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function openArchive() {
  const opening = indexedDB.open("overlap-encrypted-backup", 1);
  opening.onupgradeneeded = () => {
    opening.result.createObjectStore("parts");
    opening.result.createObjectStore("progress");
  };
  return result(opening);
}
function committed(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () =>
      reject(tx.error ?? Error("Archive transaction interrupted"));
    tx.onerror = () => reject(tx.error);
  });
}
async function exclusive<T>(work: (db: IDBDatabase) => Promise<T>) {
  return navigator.locks.request(
    "overlap-encrypted-backup",
    { ifAvailable: true },
    async (lock) => {
      if (!lock) throw Error("archive_in_use");
      const db = await openArchive();
      try {
        return await work(db);
      } finally {
        db.close();
      }
    },
  );
}
async function clear(db: IDBDatabase) {
  const tx = db.transaction(["progress", "parts"], "readwrite");
  tx.objectStore("progress").clear();
  tx.objectStore("parts").clear();
  await committed(tx);
}
export const discardExport = () => exclusive(clear);

// Only authenticated envelopes and download progress persist in the owner's browser.
export async function exportBackup(
  part: Part,
  progress: (message: string) => void,
  save: (blob: Blob) => void,
) {
  return exclusive(async (db) => {
    let checkpoint: Checkpoint | undefined = await result(
      db.transaction("progress").objectStore("progress").get("current"),
    );
    if (!checkpoint) {
      const { manifest, pages } = await part("export-start", {});
      checkpoint = { manifest, pages, next: 0 };
      const tx = db.transaction("progress", "readwrite");
      tx.objectStore("progress").put(checkpoint, "current");
      await committed(tx);
    }
    const { manifest, pages } = checkpoint;
    for (let page = checkpoint.next; page < pages; page++) {
      progress("Exporting part " + (page + 1) + " of " + pages);
      const { envelope } = await part("export-page", { manifest, page });
      const tx = db.transaction(["parts", "progress"], "readwrite");
      tx.objectStore("parts").put(envelope, page);
      tx.objectStore("progress").put(
        { manifest, pages, next: page + 1 },
        "current",
      );
      await committed(tx);
    }
    const pieces: BlobPart[] = [
      '{"version":2,"manifest":' + JSON.stringify(manifest) + ',"chunks":[',
    ];
    for (let page = 0; page < pages; page++) {
      const envelope = await result(
        db.transaction("parts").objectStore("parts").get(page),
      );
      if (typeof envelope !== "string") throw Error("incomplete_archive");
      pieces.push(new Blob([(page ? "," : "") + JSON.stringify(envelope)]));
    }
    pieces.push("]}");
    save(new Blob(pieces, { type: "application/json" }));
    // Once assembled, the local encrypted download is complete. Server staging also expires.
    try {
      await part("export-end", { manifest });
    } finally {
      await clear(db);
    }
  });
}
