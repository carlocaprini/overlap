import { stopConfirmations } from "./confirmation-store";
import {
  Apple,
  RejectedWrite,
  DestinationDenied,
  ProviderThrottle,
  Google,
  payload,
  remote,
  scopes,
  type EventIntent,
  type Observation,
  type Provider,
  type Source,
} from "../providers/calendar";
import { z } from "zod";
import { mailScopes, hasMailScopes } from "../providers/gmail";
import type { Interval } from "../domain/availability";
import {
  bounded,
  check,
  digest,
  Fault,
  random,
  seal,
  unseal,
} from "./security";
import type { Store } from "./db";
export interface Settings {
  PUBLIC_ORIGIN: string;
  OWNER_VERIFIER?: string;
  CREDENTIAL_KEY: string;
  CAPABILITY_KEY: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  TURNSTILE_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  LOCAL_FIXTURES?: string;
  READINESS_TOKEN?: string;
}
interface Row {
  provider: "google" | "icloud";
  identity: string;
  secret: string;
  generation: number;
  sources: string;
  health: string;
  checked: number | null;
}
interface DirectorySource extends Source {
  external: string;
  available: boolean;
  writeDenied?: boolean;
  writeGeneration?: number;
}
interface Credential {
  refresh?: string;
  access?: string;
  expires?: number;
  write?: boolean;
  consentRequired?: boolean;
  password?: string;
}
type Grant = {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
};
export class Connections {
  refresh?: Promise<Google>;
  // Reads can finish out of order. An earlier success cannot clear newer permission evidence.
  private observationOrder = 0;
  private sourceObservations = new Map<string, number>();
  private providerObservations = new Map<string, number>();
  constructor(
    public db: Store,
    public env: Settings,
    private onUnavailable: (onlyDestination?: string) => void = () => {},
  ) {}
  get synthetic() {
    return (
      this.env.LOCAL_FIXTURES === "true" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(
        new URL(this.env.PUBLIC_ORIGIN).hostname,
      )
    );
  }
  epoch(provider: string) {
    return (
      this.db.one<{ generation: number }>(
        "SELECT generation FROM connection_epochs WHERE provider=?",
        provider,
      )?.generation ?? 0
    );
  }
  advance(provider: string) {
    this.db.run(
      "INSERT INTO connection_epochs VALUES(?,1) ON CONFLICT(provider) DO UPDATE SET generation=generation+1",
      provider,
    );
    return this.epoch(provider);
  }
  row(provider: string) {
    return this.db.one<Row>(
      "SELECT * FROM connections WHERE provider=?",
      provider,
    );
  }
  async credentials(row: Row) {
    return unseal<Credential>(
      this.env.CREDENTIAL_KEY,
      row.provider + ":" + row.identity,
      row.secret,
    );
  }
  async connect(
    provider: Row["provider"],
    identity: string,
    credential: Credential,
    sources: Source[],
    generation: number,
    authorize: () => void,
    expectedSources = this.row(provider)?.sources,
  ) {
    const secret = await seal(
      this.env.CREDENTIAL_KEY,
      provider + ":" + identity,
      credential,
    );
    this.db.tx(() => {
      authorize();
      this.db.writable();
      const old = this.row(provider);
      check(
        this.epoch(provider) === generation &&
          (!old || old.identity === identity),
        "account_conflict",
        409,
      );
      check(old?.sources === expectedSources, "stale_grant", 409);
      check(sources.length <= 500, "calendar_limit");
      if (provider === "google" && !credential.write)
        check(
          !this.db.config().file.host.calendars.destination &&
            !this.requiresWriteGrant(),
          "destination_dependencies",
          409,
        );
      const directory = this.directory(
        old,
        sources.map((s) => ({
          ...s,
          owner: s.owner && provider === "google" && credential.write === true,
        })),
      );
      const next = this.advance(provider);
      this.db.run(
        "INSERT INTO connections VALUES(?,?,?,?,?,'unknown',?) ON CONFLICT(provider) DO UPDATE SET secret=excluded.secret,generation=excluded.generation,sources=excluded.sources",
        provider,
        identity,
        secret,
        generation + 1,
        JSON.stringify(directory),
        Date.now(),
      );
      this.directoryHealth(provider, directory, generation, next, true);
      this.recordRevision(provider, "connect");
    });
  }
  directory(old: Row | undefined, sources: Source[]): DirectorySource[] {
    const known: DirectorySource[] = JSON.parse(old?.sources ?? "[]");
    const directory = known.map((s) => ({ ...s, available: false }));
    for (const source of sources) {
      const current = directory.find((s) => s.external === source.id);
      if (current)
        Object.assign(current, {
          owner: source.owner,
          writeDenied: false,
          label: source.label,
          available: true,
        });
      else
        directory.push({
          id: crypto.randomUUID(),
          external: source.id,
          label: source.label,
          owner: source.owner,
          available: true,
        });
    }
    check(directory.length <= 1000, "calendar_limit", 422);
    return directory;
  }
  external(provider: string, id: string, historical = false) {
    const row = this.row(provider);
    check(row, "unavailable", 503);
    const sources: DirectorySource[] = JSON.parse(row.sources),
      source = sources.find((s) => s.id === id);
    check(
      source && (historical || source.available),
      "selected_calendar_unavailable",
      503,
    );
    return source.external;
  }
  async discover(provider: "google" | "icloud", authorize: () => void) {
    check(!this.synthetic, "synthetic_environment", 409);
    const row = this.row(provider);
    check(row, "unavailable", 503);
    const c = await this.credentials(row);
    const adapter =
      provider === "google"
        ? await this.google()
        : new Apple(row.identity, c.password!);
    const directory = this.directory(
      row,
      (
        await this.withProvider(provider, () => adapter.discover(), "directory")
      ).map((s) => ({
        ...s,
        owner: s.owner && provider === "google" && c.write === true,
      })),
    );
    this.db.tx(() => {
      authorize();
      this.db.writable();
      const current = this.row(provider);
      check(
        current?.generation === row.generation &&
          current.sources === row.sources,
        "stale_grant",
        409,
      );
      const generation = this.advance(provider);
      this.db.run(
        "UPDATE connections SET sources=?,generation=generation+1 WHERE provider=?",
        JSON.stringify(directory),
        provider,
      );
      this.directoryHealth(provider, directory, row.generation, generation);
      this.recordRevision(provider, "discover");
    });
  }
  private recordRevision(
    provider: Row["provider"],
    action: string,
    actor = "owner",
  ) {
    const row = this.db.one<{ revision: number }>(
      "UPDATE config SET revision=revision+1 RETURNING revision",
    )!;
    this.db.audit(actor, action, provider, "success", String(row.revision));
  }
  private directoryHealth(
    provider: Row["provider"],
    directory: DirectorySource[],
    previous: number,
    current: number,
    reconnected = false,
  ) {
    this.db.run(
      "UPDATE connection_success SET generation=? WHERE provider=? AND generation=?",
      current,
      provider,
      previous,
    );
    const calendars = this.db.config().file.host.calendars;
    const destination = provider === "google" ? calendars.destination : null;
    const required = new Set(calendars[provider]);
    if (destination) required.add(destination);
    if (!required.size) {
      this.health(provider, "verified");
      return;
    }
    let failure: "permission_lost" | "unavailable" | undefined;
    for (const id of required) {
      const entry = directory.find((source) => source.id === id);
      if (
        id === destination &&
        (!entry?.available || !entry.owner || entry.writeDenied)
      ) {
        this.sourceHealth(id, "permission_lost");
        failure = "permission_lost";
      } else if (!entry?.available) {
        this.sourceHealth(id, "unavailable");
        failure ??= "unavailable";
      }
    }
    if (failure) this.health(provider, failure);
    else if (
      reconnected &&
      ["verified", "reauth_required"].includes(this.row(provider)?.health ?? "")
    )
      this.health(provider, "unknown");
    // A directory listing cannot verify required busy coverage or advance its last success.
  }
  mailGrant() {
    return this.db.one<{
      subject: string;
      email: string;
      generation: number;
      health: string;
    }>(
      "SELECT subject,email,generation,health FROM gmail_grant WHERE subject=(SELECT identity FROM connections WHERE provider='google')",
    );
  }
  removeMail() {
    this.advance("gmail");
    this.db.run("DELETE FROM gmail_grant");
    stopConfirmations(this.db, "disconnected");
  }
  private mailRefresh?: { generation: number; token: Promise<string> };
  mailAccess() {
    const generation = this.epoch("gmail");
    if (this.mailRefresh?.generation === generation)
      return this.mailRefresh.token;
    const token = this.refreshMail().finally(() => {
      if (this.mailRefresh?.token === token) this.mailRefresh = undefined;
    });
    this.mailRefresh = { generation, token };
    return token;
  }
  private async verifySender(token: string, subject: string, email: string) {
    const verified = await payload<{
      sub: string;
      email: string;
      email_verified: boolean;
    }>(
      await remote("https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { Authorization: "Bearer " + token },
      }),
    );
    check(
      verified.sub === subject &&
        verified.email === email &&
        verified.email_verified === true,
      "unverified_sender",
      403,
    );
  }
  private async refreshMail() {
    const sender = this.mailGrant();
    check(
      !this.synthetic && sender?.health === "verified",
      "mail_setup_required",
      409,
    );
    const row = this.db.one<{ secret: string }>(
      "SELECT secret FROM gmail_grant",
    )!;
    const cred = await unseal<Credential>(
      this.env.CREDENTIAL_KEY,
      "gmail:" + sender.subject,
      row.secret,
    );
    check(
      this.mailGrant()?.generation === sender.generation,
      "stale_grant",
      409,
    );
    const until = this.retryAt("gmail", sender.generation);
    if (until) throw new ProviderThrottle(until);
    if (cred.access && (cred.expires ?? 0) > Date.now() + 60000)
      return cred.access;
    try {
      const grant = await this.token({
        grant_type: "refresh_token",
        refresh_token: cred.refresh!,
      });
      check(
        grant.scope === undefined || hasMailScopes(grant.scope),
        "insufficient_grant",
        403,
      );
      await this.verifySender(grant.access_token, sender.subject, sender.email);
      const secret = await seal(
        this.env.CREDENTIAL_KEY,
        "gmail:" + sender.subject,
        {
          refresh: grant.refresh_token || cred.refresh,
          access: grant.access_token,
          expires: Date.now() + grant.expires_in * 1000,
        },
      );
      check(
        this.mailGrant()?.generation === sender.generation,
        "stale_grant",
        409,
      );
      this.db.run(
        "UPDATE gmail_grant SET secret=? WHERE generation=?",
        secret,
        sender.generation,
      );
      return grant.access_token;
    } catch (e) {
      if (e instanceof ProviderThrottle)
        this.rememberBackoff("gmail", sender.generation, e.retryAt);
      if (
        e instanceof Fault &&
        [
          "invalid_grant",
          "insufficient_grant",
          "unverified_sender",
          "reauth_required",
        ].includes(e.code)
      )
        this.db.run(
          "UPDATE gmail_grant SET health='reauth_required' WHERE generation=?",
          sender.generation,
        );
      throw e;
    }
  }
  async start(session: string, write: boolean, mail = false) {
    this.db.writable();
    check(!this.synthetic, "synthetic_environment", 409);
    check(
      this.env.GOOGLE_CLIENT_ID && this.env.GOOGLE_CLIENT_SECRET,
      "setup_required",
      503,
    );
    if (mail) check(this.row("google"), "google_required", 409);
    const generation = this.epoch("google");
    const mailGeneration = mail ? this.epoch("gmail") : undefined;
    const state = random(),
      verifier = random(),
      hash = await digest(state);
    const body = await seal(this.env.CREDENTIAL_KEY, "oauth:" + hash, {
      write,
      verifier,
      generation,
      mailGeneration,
    });
    this.db.run(
      "INSERT INTO grants VALUES(?,?,?,?)",
      hash,
      session,
      body,
      Date.now() + 600000,
    );
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: this.env.GOOGLE_CLIENT_ID,
      redirect_uri: this.env.PUBLIC_ORIGIN + "/api/v1/google/callback",
      scope: (mail ? mailScopes : scopes(write)).join(" "),
      state,
      code_challenge: await digest(verifier),
      code_challenge_method: "S256",
      access_type: "offline",
      prompt: "consent",
    }).toString();
    return { url: url.href };
  }
  async exchange(
    state: string,
    code: string,
    session: string,
    authorize: () => void,
  ) {
    this.db.writable();
    check(!this.synthetic, "synthetic_environment", 409);
    const hash = await digest(state);
    const tx = this.db.tx(() => {
      const row = this.db.one<{ body: string }>(
        "SELECT body FROM grants WHERE hash=? AND session=? AND expires>?",
        hash,
        session,
        Date.now(),
      );
      check(row, "invalid_grant", 403);
      this.db.run("DELETE FROM grants WHERE hash=?", hash);
      return row;
    });
    const { write, verifier, generation, mailGeneration } = await unseal<{
      mailGeneration?: number;
      write: boolean;
      verifier: string;
      generation: number;
    }>(this.env.CREDENTIAL_KEY, "oauth:" + hash, tx.body);
    const grant = await this.token({
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: this.env.PUBLIC_ORIGIN + "/api/v1/google/callback",
    });
    check(
      typeof grant.scope === "string" &&
        (mailGeneration !== undefined
          ? hasMailScopes(grant.scope)
          : scopes(write).every((s) => grant.scope!.split(/\s+/).includes(s))),
      "insufficient_grant",
      403,
    );
    const info = await payload<{
      sub: string;
      email?: string;
      email_verified?: boolean;
    }>(
      await remote("https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { Authorization: "Bearer " + grant.access_token },
      }),
    );
    check(
      typeof info.sub === "string" && info.sub.length > 0,
      "invalid_identity",
      403,
    );
    const old = this.row("google");
    check(!old || old.identity === info.sub, "account_conflict", 409);
    if (mailGeneration !== undefined) {
      check(
        old?.identity === info.sub &&
          info.email_verified === true &&
          z.email().max(254).safeParse(info.email).success,
        "unverified_sender",
        403,
      );
      check(grant.refresh_token, "offline_grant_required", 403);
      // Verify this grant can independently obtain a durable sending token.
      const fresh = await this.token({
        grant_type: "refresh_token",
        refresh_token: grant.refresh_token,
      });
      check(
        hasMailScopes(fresh.scope ?? grant.scope),
        "insufficient_grant",
        403,
      );
      await this.verifySender(fresh.access_token, info.sub, info.email!);
      const secret = await seal(this.env.CREDENTIAL_KEY, "gmail:" + info.sub, {
        refresh: fresh.refresh_token || grant.refresh_token,
        access: fresh.access_token,
        expires: Date.now() + fresh.expires_in * 1000,
      });
      this.db.tx(() => {
        authorize();
        this.db.writable();
        check(
          this.epoch("google") === generation &&
            this.row("google")?.identity === info.sub &&
            this.epoch("gmail") === mailGeneration,
          "stale_grant",
          409,
        );
        const next = this.advance("gmail");
        this.db.run(
          "INSERT OR REPLACE INTO gmail_grant VALUES(1,?,?,?,?, 'verified')",
          info.sub,
          info.email!,
          next,
          secret,
        );
        this.recordRevision("google", "connect_email");
      });
      return "Notifications";
    }
    const refresh =
      grant.refresh_token || (old && (await this.credentials(old)).refresh);
    check(refresh, "offline_grant_required", 403);
    await this.connect(
      "google",
      info.sub,
      {
        refresh,
        access: grant.access_token,
        expires: Date.now() + grant.expires_in * 1000,
        write,
      },
      await new Google(grant.access_token).discover(),
      generation,
      authorize,
      old?.sources,
    );
  }
  token(fields: Record<string, string>) {
    check(!this.synthetic, "synthetic_environment", 409);
    return remote("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({
        ...fields,
        client_id: this.env.GOOGLE_CLIENT_ID ?? "",
        client_secret: this.env.GOOGLE_CLIENT_SECRET ?? "",
      }),
    }).then(async (r) => {
      if (r.status === 400) {
        const error = JSON.parse(await bounded(r, 8192)) as { error?: string };
        throw new Fault(
          error.error === "invalid_grant"
            ? "invalid_grant"
            : "provider_unavailable",
          503,
        );
      }
      return payload<Grant>(r);
    });
  }
  rememberBackoff(
    provider: Row["provider"] | "gmail",
    generation: number,
    until: number,
  ) {
    if (until <= Date.now() || this.epoch(provider) !== generation) return;
    this.db.run(
      "INSERT INTO provider_backoff VALUES(?,?,?) ON CONFLICT(provider) DO UPDATE SET until=CASE WHEN generation=excluded.generation THEN max(until,excluded.until) ELSE excluded.until END,generation=excluded.generation",
      provider,
      generation,
      until,
    );
  }
  retryAt(provider: Row["provider"] | "gmail", generation: number) {
    return (
      this.db.one<{ until: number }>(
        "SELECT until FROM provider_backoff WHERE provider=? AND generation=? AND until>?",
        provider,
        generation,
        Date.now(),
      )?.until ?? 0
    );
  }
  async withProvider<T>(
    provider: Row["provider"],
    work: () => Promise<T>,
    purpose: "read" | "directory" | "mutation" = "read",
  ) {
    const generation = this.epoch(provider);
    const until = this.retryAt(provider, generation);
    if (until) {
      if (purpose === "mutation")
        throw new RejectedWrite("write_deferred", 409, until);
      throw new ProviderThrottle(until);
    }
    try {
      return await work();
    } catch (error) {
      if (this.epoch(provider) === generation) {
        const retryAt =
          error instanceof ProviderThrottle || error instanceof RejectedWrite
            ? error.retryAt
            : 0;
        if (retryAt) this.rememberBackoff(provider, generation, retryAt);
        if (
          error instanceof Fault &&
          ["invalid_grant", "reauth_required"].includes(error.code)
        )
          this.health(provider, "reauth_required");
        else if (purpose === "directory" || retryAt)
          this.health(provider, "unavailable");
      }
      throw error;
    }
  }
  async google() {
    if (!this.refresh)
      this.refresh = this.loadGoogle().finally(() => {
        this.refresh = undefined;
      });
    return this.refresh;
  }
  async loadGoogle() {
    check(!this.synthetic, "synthetic_environment", 409);
    const row = this.row("google");
    check(row, "google_required", 503);
    const c = await this.credentials(row);
    check(!c.consentRequired, "reauth_required", 503);
    if (c.access && (c.expires ?? 0) > Date.now() + 60000)
      return new Google(c.access);
    const g = await this.withProvider(
      "google",
      () =>
        this.token({
          grant_type: "refresh_token",
          refresh_token: c.refresh ?? "",
        }),
      "directory",
    );
    const reduced =
      g.scope !== undefined &&
      (typeof g.scope !== "string" ||
        !scopes(c.write === true).every((s) =>
          g.scope!.split(/\s+/).includes(s),
        ));
    const secret = await seal(
      this.env.CREDENTIAL_KEY,
      "google:" + row.identity,
      {
        ...c,
        consentRequired: reduced,
        access: reduced ? undefined : g.access_token,
        refresh: g.refresh_token || c.refresh,
        expires: Date.now() + g.expires_in * 1000,
      },
    );
    check(
      this.row("google")?.generation === row.generation,
      "stale_grant",
      409,
    );
    this.db.tx(() => {
      const generation = reduced ? this.advance("google") : row.generation;
      this.db.run(
        "UPDATE connections SET secret=?,generation=? WHERE provider='google' AND generation=?",
        secret,
        generation,
        row.generation,
      );
      if (reduced) {
        this.db.run(
          "UPDATE connection_success SET generation=? WHERE provider='google' AND generation=?",
          generation,
          row.generation,
        );
        this.recordRevision("google", "reduced_grant", "system");
        this.health("google", "reauth_required");
      }
    });
    check(!reduced, "reauth_required", 503);
    return new Google(g.access_token);
  }
  async addApple(login: string, password: string, authorize: () => void) {
    check(!this.synthetic, "synthetic_environment", 409);
    const old = this.row("icloud"),
      generation = this.epoch("icloud");
    check(!old || old.identity === login, "account_conflict", 409);
    await this.connect(
      "icloud",
      login,
      { password },
      await new Apple(login, password).discover(),
      generation,
      authorize,
    );
  }
  requiresWriteGrant() {
    return Boolean(
      this.db.one(
        "SELECT 1 FROM bookings WHERE (state IN ('confirmed','pending') AND start+duration*60000>?) OR id IN(SELECT booking FROM ops WHERE phase NOT IN ('done','failed')) LIMIT 1",
        Date.now(),
      ),
    );
  }
  disconnect(provider: string, revision: number) {
    this.db.tx(() => {
      const { revision: rev, file } = this.db.config();
      check(rev === revision, "stale_revision", 409);
      check(provider === "google" || provider === "icloud", "invalid_provider");
      check(
        !file.host.calendars[provider].length &&
          (provider !== "google" || !file.host.calendars.destination),
        "selected_calendar",
        409,
      );
      if (provider === "google")
        check(!this.requiresWriteGrant(), "destination_dependencies", 409);
      this.advance(provider);
      if (provider === "google") this.removeMail();
      const old = this.row(provider);
      for (const source of JSON.parse(
        old?.sources ?? "[]",
      ) as DirectorySource[])
        this.sourceObservations.delete(source.id);
      this.db.run("DELETE FROM connections WHERE provider=?", provider);
      this.db.run("DELETE FROM connection_success WHERE provider=?", provider);
      if (provider === "google") this.db.pruneDestinations();
      this.recordRevision(provider, "disconnect");
    });
  }
  list() {
    const health = new Map(
      this.db
        .rows<{
          source: string;
          health: string;
          checked: number;
          last_success: number | null;
        }>("SELECT * FROM source_health")
        .map((r) => [r.source, r]),
    );
    return this.db
      .rows<Row & { lastSuccess: number | null }>(
        "SELECT c.provider,c.generation,c.sources,c.health,c.checked,s.checked AS lastSuccess FROM connections c LEFT JOIN connection_success s ON c.provider=s.provider AND c.generation=s.generation",
      )
      .map((r) => ({
        ...r,
        nextRetry: this.retryAt(r.provider, r.generation) || null,
        sources: (JSON.parse(r.sources) as DirectorySource[]).map(
          ({ id, label, owner, available, writeDenied }) => ({
            id,
            label,
            owner: owner && !writeDenied,
            available,
            health: writeDenied
              ? "permission_lost"
              : (health.get(id)?.health ?? "unknown"),
            checked: health.get(id)?.checked ?? null,
            lastSuccess: health.get(id)?.last_success ?? null,
          }),
        ),
      }));
  }
  private destinationAccess(id: string, denied: boolean, generation: number) {
    const row = this.row("google");
    if (!row || row.generation !== generation) return;
    const directory: DirectorySource[] = JSON.parse(row.sources);
    const entry = directory.find((s) => s.id === id);
    if (!entry) return;
    entry.writeDenied = denied;
    if (denied) entry.writeGeneration = (entry.writeGeneration ?? 0) + 1;
    if (!denied) {
      entry.owner = true;
      entry.available = true;
    }
    this.db.run(
      "UPDATE connections SET sources=? WHERE provider='google' AND generation=?",
      JSON.stringify(directory),
      generation,
    );
    if (denied) {
      this.sourceHealth(id, "permission_lost");
      if (this.db.config().file.host.calendars.destination === id)
        this.health("google", "permission_lost");
      else this.onUnavailable(id);
    }
  }
  async provider(destination: string): Promise<Provider> {
    if (this.synthetic) return this.mock();
    const generation = this.epoch("google");
    const google = await this.google();
    check(this.epoch("google") === generation, "stale_grant", 409);
    return {
      busy: async (range: Interval) => {
        const { file, bookingRevision } = this.db.config(),
          c = file.host.calendars;
        check(c.destination, "unavailable", 503);
        const failures = new Set<string>();
        const observation = ++this.observationOrder;
        const tracked = async <T>(
          provider: "google" | "icloud",
          work: () => Promise<T>,
        ) => {
          try {
            const result = await this.withProvider(provider, work);
            if (this.db.config().bookingRevision === bookingRevision)
              this.health(provider, "verified", observation);
            return result;
          } catch (e) {
            if (this.db.config().bookingRevision === bookingRevision) {
              const historicalOnly =
                provider === "google" &&
                destination !== c.destination &&
                failures.size === 1 &&
                failures.has(destination) &&
                (!c.google.includes(destination) ||
                  (e instanceof Fault &&
                    [
                      "destination_permission_lost",
                      "destination_not_owned",
                    ].includes(e.code)));
              if (historicalOnly) this.onUnavailable(destination);
              else
                this.health(
                  provider,
                  e instanceof Fault && e.code === "reauth_required"
                    ? "reauth_required"
                    : e instanceof Fault &&
                        [
                          "destination_not_owned",
                          "destination_permission_lost",
                        ].includes(e.code)
                      ? "permission_lost"
                      : "unavailable",
                  observation,
                );
            }
            throw e;
          }
        };
        const googleIds = [
          ...new Set([...c.google, c.destination, destination]),
        ];
        const source = (id: string, complete: boolean) => {
          if (!complete) failures.add(id);
          if (this.db.config().bookingRevision === bookingRevision)
            this.sourceHealth(
              id,
              complete ? "verified" : "unavailable",
              observation,
            );
        };
        const intervals = await tracked("google", async () => {
          const directory: DirectorySource[] = JSON.parse(
            this.row("google")?.sources ?? "[]",
          );
          for (const required of new Set([c.destination, destination])) {
            const entry = directory.find((s) => s.id === required);
            if (
              entry &&
              (entry.writeDenied || !entry.owner || !entry.available)
            ) {
              // FreeBusy can remain readable after write access is revoked.
              // Only an authoritative owner-role check can clear a known denial.
              const owns = await google.owns(entry.external);
              const current = this.row("google");
              check(
                this.db.config().bookingRevision === bookingRevision &&
                  current?.generation === generation &&
                  (JSON.parse(current.sources) as DirectorySource[]).some(
                    (s) =>
                      s.id === required &&
                      s.writeGeneration === entry.writeGeneration,
                  ),
                "stale_grant",
                409,
              );
              if (!owns) {
                failures.add(required!);
                this.sourceHealth(required!, "permission_lost", observation);
                throw new Fault(
                  entry.writeDenied
                    ? "destination_permission_lost"
                    : "destination_not_owned",
                  503,
                );
              }
              this.destinationAccess(required!, false, generation);
            } else if (!entry?.owner || !entry.available) {
              source(required!, false);
              throw new Fault("destination_not_owned", 503);
            }
          }
          const sources = new Map(
            googleIds.map((id) => [this.external("google", id), id]),
          );
          const unseen = new Set(sources.values());
          try {
            return await google.busy(
              [...sources.keys()],
              range,
              (external, complete) => {
                const id = sources.get(external)!;
                unseen.delete(id);
                source(id, complete);
              },
            );
          } catch (error) {
            for (const id of unseen) source(id, false);
            throw error;
          }
        });
        if (c.icloud.length)
          await tracked("icloud", async () => {
            const row = this.row("icloud");
            check(row, "unavailable", 503);
            const creds = await this.credentials(row);
            const apple = new Apple(row.identity, creds.password!);
            for (const id of c.icloud) {
              try {
                intervals.push(
                  ...(await apple.busy(
                    [this.external("icloud", id)],
                    range,
                    file.host.profile.zone,
                  )),
                );
                source(id, true);
              } catch (e) {
                source(id, false);
                throw e;
              }
            }
          });
        return intervals;
      },
      observe: (i) =>
        this.withProvider("google", () =>
          google.observe({
            ...i,
            destination: this.external("google", i.destination, true),
          }),
        ),
      write: async (k, i) => {
        let calendar: string;
        try {
          const r = this.row("google");
          check(
            r &&
              (await this.credentials(r)).write &&
              this.epoch("google") === generation,
            "write_grant_required",
            403,
          );
          calendar = this.external("google", i.destination, true);
        } catch {
          // No event request has left this adapter.
          throw new RejectedWrite("write_rejected", 409);
        }
        try {
          await this.withProvider(
            "google",
            () => google.write(k, { ...i, destination: calendar }),
            "mutation",
          );
        } catch (error) {
          if (error instanceof DestinationDenied)
            this.destinationAccess(i.destination, true, generation);
          throw error;
        }
      },
    };
  }
  sourceHealth(
    id: string,
    health: string,
    observation = ++this.observationOrder,
  ) {
    if (observation < (this.sourceObservations.get(id) ?? 0)) return;
    this.sourceObservations.set(id, observation);
    this.db.run(
      "INSERT INTO source_health VALUES(?,?,?,?) ON CONFLICT(source) DO UPDATE SET health=excluded.health,checked=excluded.checked,last_success=coalesce(excluded.last_success,source_health.last_success)",
      id,
      health,
      Date.now(),
      health === "verified" ? Date.now() : null,
    );
  }
  health(
    provider: "google" | "icloud",
    health: string,
    observation = ++this.observationOrder,
  ) {
    if (observation < (this.providerObservations.get(provider) ?? 0)) return;
    this.providerObservations.set(provider, observation);
    if (
      health !== "verified" &&
      (provider === "google" ||
        this.db.config().file.host.calendars.icloud.length)
    )
      this.onUnavailable();
    const now = Date.now();
    this.db.run(
      "UPDATE connections SET health=?,checked=? WHERE provider=?",
      health,
      now,
      provider,
    );
    if (health === "verified")
      this.db.run(
        "INSERT INTO connection_success SELECT provider,generation,? FROM connections WHERE provider=? ON CONFLICT(provider) DO UPDATE SET generation=excluded.generation,checked=excluded.checked",
        now,
        provider,
      );
  }
  mock(): Provider {
    this.db.run(
      "CREATE TABLE IF NOT EXISTS fixture_events(id TEXT PRIMARY KEY,body TEXT NOT NULL)",
    );
    const get = (id: string) => {
      const row = this.db.one<{ body: string }>(
        "SELECT body FROM fixture_events WHERE id=?",
        id,
      );
      return row ? (JSON.parse(row.body) as Observation) : null;
    };
    return {
      busy: async () =>
        this.db
          .rows<{ body: string }>("SELECT body FROM fixture_events")
          .map((r) => JSON.parse(r.body) as Observation)
          .filter((e) => !e.cancelled)
          .map((e) => [e.start, e.end]),
      observe: async (i: EventIntent) => get(i.id),
      write: async (kind, i) => {
        const old = get(i.id);
        check(
          kind === "create" ? !old : old?.etag === i.etag,
          "revision_conflict",
          409,
        );
        const event: Observation = {
          id: i.id,
          booking: i.booking,
          op: i.op,
          start: i.start,
          end: i.start + i.duration * 60000,
          email: i.guest.email,
          etag: random(),
          meet: "",
          location: i.externalUrl,
          cancelled: kind === "cancel",
        };
        this.db.run(
          "INSERT OR REPLACE INTO fixture_events VALUES(?,?)",
          i.id,
          JSON.stringify(event),
        );
      },
    };
  }
}
