import { stopConfirmations } from "./confirmation-store";
import {
  Apple,
  ConditionalRejection,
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
import {
  GoogleFocus,
  verifiesFocusEvent,
  verifiesFocusTombstone,
  type FocusEventIntent,
} from "../providers/focus-google";
import {
  AppleFocus,
  verifiesAppleFocus,
  type AppleFocusIntent,
  type AppleFocusObservation,
} from "../providers/focus-apple";
import type { FocusDriver, FocusIntent } from "./focus";
import { z } from "zod";
import { mailScopes, hasMailScopes } from "../providers/gmail";
import type { Interval } from "../domain/availability";
import {
  bounded,
  canonical,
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
const googleFocusIntent = (intent: FocusIntent): FocusEventIntent => ({
  id: intent.event,
  block: intent.block,
  operation: intent.operation,
  destination: intent.calendar,
  start: intent.start,
  duration: intent.duration,
  title: intent.title,
  objective: intent.objective,
  etag: intent.etag,
});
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
  focusWritable?: boolean;
  focusGeneration?: number;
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
  private availabilityFailures = 0;
  // Reads can finish out of order. An earlier success cannot clear newer permission evidence.
  private observationOrder = 0;
  private sourceObservations = new Map<string, number>();
  private providerObservations = new Map<string, number>();
  constructor(
    public db: Store,
    public env: Settings,
    private onUnavailable: (onlyDestination?: string) => void = () => {},
  ) {}
  private unavailable(destination?: string) {
    this.availabilityFailures++;
    this.onUnavailable(destination);
  }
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
            this.db.config().file.host.focus.destination?.provider !==
              "google" &&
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
  async authorizeIcloudFocus(
    id: string,
    revision: number,
    request: string,
    authorize: () => void,
  ) {
    const fingerprint = await digest(
      canonical({ action: "authorize_icloud_focus", id, revision, request }),
    );
    const replay = () => {
      const prior = this.db.one<{
        actor: string;
        fingerprint: string;
        result: string;
      }>("SELECT * FROM requests WHERE id=?", request);
      if (!prior) return undefined;
      check(
        prior.actor === "owner" && prior.fingerprint === fingerprint,
        "request_conflict",
        409,
      );
      return JSON.parse(prior.result) as { revision: number };
    };
    authorize();
    const previous = replay();
    if (previous) return previous;
    const config = this.db.config();
    check(config.revision === revision, "stale_revision", 409);
    check(
      config.file.host.calendars.icloud.includes(id),
      "focus_destination_not_selected",
      409,
    );
    const row = this.row("icloud");
    check(
      row && typeof row.identity === "string" && row.identity.length > 0,
      "focus_destination_unavailable",
      409,
    );
    const source = (JSON.parse(row.sources) as DirectorySource[]).find(
      (s) =>
        s.id === id &&
        s.available === true &&
        typeof s.external === "string" &&
        s.external.length > 0,
    );
    check(source, "focus_destination_unavailable", 409);
    if (!this.synthetic) {
      const credential = await this.credentials(row);
      check(credential.password, "focus_destination_unavailable", 409);
      const eligible = await this.withProvider(
        "icloud",
        () =>
          new Apple(row.identity, credential.password!).focusEligible(
            source.external,
          ),
        "directory",
      );
      check(eligible, "focus_destination_unavailable", 409);
    }
    return this.db.tx(() => {
      authorize();
      this.db.writable();
      const duplicate = replay();
      if (duplicate) return duplicate;
      const current = this.row("icloud"),
        currentConfig = this.db.config();
      check(
        currentConfig.revision === revision &&
          current?.generation === row.generation &&
          current.sources === row.sources &&
          current.health === row.health &&
          current.checked === row.checked,
        "stale_revision",
        409,
      );
      check(
        currentConfig.file.host.calendars.icloud.includes(id),
        "focus_destination_not_selected",
        409,
      );
      const sources = JSON.parse(current.sources) as DirectorySource[];
      const selected = sources.find(
        (s) =>
          s.id === id &&
          s.available === true &&
          typeof s.external === "string" &&
          s.external.length > 0,
      );
      check(selected, "focus_destination_unavailable", 409);
      selected.focusWritable = true;
      selected.focusGeneration = current.generation;
      this.db.run(
        "UPDATE connections SET sources=? WHERE provider='icloud' AND generation=?",
        JSON.stringify(sources),
        current.generation,
      );
      this.db.run(
        "INSERT INTO focus_authorizations VALUES('icloud',?,1) ON CONFLICT(provider) DO UPDATE SET generation=excluded.generation,enabled=1",
        current.generation,
      );
      this.health("icloud", "verified");
      this.recordRevision("icloud", "authorize_focus");
      const result = { revision: this.db.config().revision };
      this.db.run(
        "INSERT INTO requests VALUES(?,?,?,?)",
        request,
        "owner",
        fingerprint,
        JSON.stringify(result),
      );
      return result;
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
        "SELECT 1 FROM bookings WHERE (state IN ('confirmed','pending') AND start+duration*60000>?) OR id IN(SELECT booking FROM ops WHERE phase NOT IN ('done','failed')) UNION ALL SELECT 1 FROM focus_blocks b JOIN focus_holds h ON h.block=b.id WHERE b.provider='google' LIMIT 1",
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
        file.host.focus.destination?.provider !== provider &&
          !this.db.one(
            "SELECT 1 FROM focus_blocks b JOIN focus_holds h ON h.block=b.id WHERE b.provider=? LIMIT 1",
            provider,
          ),
        "focus_destination_in_use",
        409,
      );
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
      if (provider === "icloud")
        this.db.run("DELETE FROM focus_authorizations WHERE provider='icloud'");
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
          ({
            id,
            label,
            owner,
            available,
            writeDenied,
            focusWritable,
            focusGeneration,
          }) => ({
            id,
            label,
            owner: owner && !writeDenied,
            focusWritable:
              r.health !== "verified" || available !== true
                ? false
                : r.provider === "google"
                  ? owner && !writeDenied && available === true
                  : focusWritable === true &&
                    focusGeneration === r.generation &&
                    Boolean(
                      this.db.one(
                        "SELECT 1 FROM focus_authorizations WHERE provider='icloud' AND enabled=1 AND generation=?",
                        r.generation,
                      ),
                    ),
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
      else this.unavailable(id);
    }
  }
  async provider(
    destination: string,
    additionalDestinations: string[] = [],
    exclude?: FocusIntent,
  ): Promise<Provider> {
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
              const failedDestination =
                failures.size === 1 ? [...failures][0] : null;
              const historicalOnly =
                provider === "google" &&
                failedDestination !== null &&
                failedDestination !== c.destination &&
                [destination, ...additionalDestinations].includes(
                  failedDestination,
                ) &&
                (!c.google.includes(failedDestination) ||
                  (e instanceof Fault &&
                    [
                      "destination_permission_lost",
                      "destination_not_owned",
                    ].includes(e.code)));
              if (historicalOnly) this.unavailable(failedDestination!);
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
          ...new Set([
            ...c.google,
            c.destination,
            destination,
            ...additionalDestinations,
          ]),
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
          for (const required of new Set([
            c.destination,
            destination,
            ...additionalDestinations,
          ])) {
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
            const excluded =
              exclude?.provider === "google" ? exclude : undefined;
            const other = [...sources.keys()].filter(
              (id) => !excluded || id !== excluded.calendar,
            );
            const busy = other.length
              ? await google.busy(other, range, (external, complete) => {
                  const id = sources.get(external)!;
                  unseen.delete(id);
                  source(id, complete);
                })
              : [];
            if (excluded) {
              check(
                sources.get(excluded.calendar) === excluded.source,
                "focus_destination_unavailable",
                409,
              );
              busy.push(
                ...(await new GoogleFocus(google).busyExcluding(
                  googleFocusIntent(excluded),
                  range,
                )),
              );
              unseen.delete(excluded.source);
              source(excluded.source, true);
            }
            return busy;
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
                    exclude?.provider === "icloud" && exclude.source === id
                      ? {
                          calendar: exclude.calendar,
                          resource: exclude.event,
                          etag: exclude.etag,
                        }
                      : undefined,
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
  private guestDestinations() {
    return this.db
      .rows<{ destination: string }>(
        "SELECT DISTINCT b.destination FROM bookings b JOIN holds h ON h.booking=b.id WHERE h.start+h.duration*60000+h.after*60000>? OR EXISTS (SELECT 1 FROM ops o WHERE o.booking=b.id AND o.phase NOT IN ('done','failed')) ORDER BY b.destination",
        Date.now(),
      )
      .map((row) => row.destination);
  }
  async focusBusy(range: Interval, exclude?: FocusIntent): Promise<Interval[]> {
    const snapshot = this.db.config(),
      calendars = snapshot.file.host.calendars;
    const googleGeneration = this.epoch("google"),
      icloudGeneration = this.epoch("icloud"),
      failureGeneration = this.availabilityFailures,
      historical = this.guestDestinations();
    const intervals: Interval[] = [];
    if (exclude) {
      const target = this.db.focusDestination(snapshot.file, {
        provider: exclude.provider,
        id: exclude.source,
      });
      check(
        target.account === exclude.account &&
          target.calendar === exclude.calendar,
        "focus_destination_unavailable",
        409,
      );
    }
    if (!this.synthetic && !calendars.destination)
      check(historical.length === 0, "focus_destination_unavailable", 503);
    if (this.synthetic) intervals.push(...(await this.mock().busy(range)));
    // The existing guest coverage path checks selected sources as well as a
    // particular guest destination. Include each still-protected historical
    // destination so switching the current calendar cannot hide its events.
    else if (calendars.destination) {
      const destinations = [...new Set([calendars.destination, ...historical])];
      check(destinations.length <= 24, "coverage_limit", 503);
      intervals.push(
        ...(await (
          await this.provider(calendars.destination, destinations, exclude)
        ).busy(range)),
      );
    } else {
      if (calendars.google.length) {
        const google = await this.google();
        const ids = calendars.google
          .filter(
            (id) => !(exclude?.provider === "google" && exclude.source === id),
          )
          .map((id) => this.external("google", id));
        intervals.push(
          ...(await this.withProvider("google", async () => {
            const busy = ids.length ? await google.busy(ids, range) : [];
            if (exclude?.provider === "google")
              busy.push(
                ...(await new GoogleFocus(google).busyExcluding(
                  googleFocusIntent(exclude),
                  range,
                )),
              );
            return busy;
          })),
        );
      }
      if (calendars.icloud.length) {
        const row = this.row("icloud");
        check(row, "provider_unavailable", 503);
        const credential = await this.credentials(row);
        check(credential.password, "provider_unavailable", 503);
        const apple = new Apple(row.identity, credential.password);
        for (const id of calendars.icloud)
          intervals.push(
            ...(await this.withProvider("icloud", () =>
              apple.busy(
                [this.external("icloud", id)],
                range,
                snapshot.file.host.profile.zone,
                exclude?.provider === "icloud" && exclude.source === id
                  ? {
                      calendar: exclude.calendar,
                      resource: exclude.event,
                      etag: exclude.etag,
                    }
                  : undefined,
              ),
            )),
          );
      }
    }
    check(
      this.db.config().bookingRevision === snapshot.bookingRevision &&
        this.epoch("google") === googleGeneration &&
        this.epoch("icloud") === icloudGeneration &&
        this.availabilityFailures === failureGeneration &&
        JSON.stringify(this.guestDestinations()) === JSON.stringify(historical),
      "stale_revision",
      409,
    );
    return intervals;
  }
  async verifyFocusCoverage(revision: number, authorize: () => void) {
    const snapshot = this.db.config();
    check(snapshot.revision === revision, "stale_revision", 409);
    const observation = ++this.observationOrder;
    const googleGeneration = this.epoch("google"),
      icloudGeneration = this.epoch("icloud"),
      failureGeneration = this.availabilityFailures,
      historical = this.guestDestinations();
    const now = Date.now();
    await this.focusBusy([now, now + 60000]);
    this.db.tx(() => {
      authorize();
      check(
        this.db.config().revision === revision &&
          this.epoch("google") === googleGeneration &&
          this.epoch("icloud") === icloudGeneration &&
          this.availabilityFailures === failureGeneration &&
          JSON.stringify(this.guestDestinations()) ===
            JSON.stringify(historical),
        "stale_revision",
        409,
      );
      if (
        snapshot.file.host.calendars.google.length ||
        snapshot.file.host.calendars.destination
      )
        this.health("google", "verified", observation);
      if (snapshot.file.host.calendars.icloud.length)
        this.health("icloud", "verified", observation);
    });
    return { verified: true };
  }
  async focusDriver(snapshot: FocusIntent): Promise<FocusDriver> {
    const destination = { provider: snapshot.provider, id: snapshot.source };
    const initial = this.db.focusDestination(
      this.db.config().file,
      destination,
    );
    check(
      initial.account === snapshot.account &&
        initial.calendar === snapshot.calendar,
      "focus_destination_unavailable",
      409,
    );
    const guard = () => {
      const current = this.db.focusDestination(
        this.db.config().file,
        destination,
      );
      check(
        current.account === snapshot.account &&
          current.calendar === snapshot.calendar &&
          current.generation === initial.generation,
        "stale_grant",
        409,
      );
    };
    if (this.synthetic) return this.mockFocus(snapshot, guard);
    const row = this.row(snapshot.provider);
    check(
      row &&
        row.identity === snapshot.account &&
        row.generation === initial.generation,
      "focus_destination_unavailable",
      409,
    );
    const credential = await this.credentials(row);
    guard();
    if (snapshot.provider === "google") {
      check(credential.write === true, "focus_destination_unavailable", 409);
      const google = await this.google();
      check(
        await google.owns(snapshot.calendar),
        "focus_destination_unavailable",
        409,
      );
      guard();
      const adapter = new GoogleFocus(google);
      const convert = googleFocusIntent;
      return {
        observe: async (intent) => {
          guard();
          const value = await this.withProvider("google", () =>
            adapter.observe(convert(intent)),
          );
          guard();
          return value
            ? {
                matches: verifiesFocusEvent(value, convert(intent)),
                cancelled: value.cancelled,
                tombstone: verifiesFocusTombstone(value, convert(intent)),
                movedStart:
                  Number.isSafeInteger(value.start) &&
                  verifiesFocusEvent(value, {
                    ...convert(intent),
                    start: value.start,
                  })
                    ? value.start
                    : undefined,
                etag: value.etag,
                raw: value,
              }
            : null;
        },
        write: async (kind, intent) => {
          guard();
          await this.withProvider(
            "google",
            () => adapter.write(kind, convert(intent)),
            "mutation",
          );
          guard();
        },
      };
    }
    check(credential.password, "focus_destination_unavailable", 409);
    const apple = new Apple(row.identity, credential.password);
    check(
      await this.withProvider(
        "icloud",
        () => apple.focusEligible(snapshot.calendar),
        "directory",
      ),
      "focus_destination_unavailable",
      409,
    );
    guard();
    const adapter = new AppleFocus(apple);
    const convert = (intent: FocusIntent): AppleFocusIntent => ({
      resource: intent.event,
      block: intent.block,
      operation: intent.operation,
      calendar: intent.calendar,
      start: intent.start,
      duration: intent.duration,
      title: intent.title,
      objective: intent.objective,
      created: intent.created,
      etag: intent.etag,
    });
    return {
      observe: async (intent) => {
        guard();
        const value = await this.withProvider("icloud", () =>
          adapter.observe(convert(intent)),
        );
        guard();
        return value
          ? {
              matches: verifiesAppleFocus(value, convert(intent)),
              cancelled: false,
              movedStart:
                Number.isSafeInteger(value.start) &&
                verifiesAppleFocus(value, {
                  ...convert(intent),
                  start: value.start,
                })
                  ? value.start
                  : undefined,
              etag: value.etag,
              raw: value,
            }
          : null;
      },
      write: async (kind, intent, previous) => {
        guard();
        await this.withProvider(
          "icloud",
          () =>
            adapter.write(
              kind,
              convert(intent),
              previous
                ? {
                    expected: convert(previous.intent),
                    observation: previous.observation
                      .raw as AppleFocusObservation,
                  }
                : undefined,
            ),
          "mutation",
        );
        guard();
      },
    };
  }
  private mockFocus(snapshot: FocusIntent, guard: () => void): FocusDriver {
    this.db.run(
      "CREATE TABLE IF NOT EXISTS fixture_focus_events(id TEXT PRIMARY KEY,body TEXT NOT NULL)",
    );
    const id = [
      snapshot.provider,
      snapshot.account,
      snapshot.calendar,
      snapshot.event,
    ].join(":");
    const read = () => {
      const row = this.db.one<{ body: string }>(
        "SELECT body FROM fixture_focus_events WHERE id=?",
        id,
      );
      return row ? (JSON.parse(row.body) as FocusIntent) : null;
    };
    return {
      observe: async (intent) => {
        guard();
        const value = read();
        if (!value) return null;
        const matches =
          value.block === intent.block &&
          value.operation === intent.operation &&
          value.event === intent.event &&
          value.start === intent.start &&
          value.duration === intent.duration &&
          value.title === intent.title &&
          value.objective === intent.objective;
        const identity =
          value.block === intent.block &&
          value.operation === intent.operation &&
          value.event === intent.event &&
          value.duration === intent.duration &&
          value.title === intent.title &&
          value.objective === intent.objective;
        return {
          matches,
          cancelled: false,
          movedStart: identity ? value.start : undefined,
          etag: value.etag,
          raw: value,
        };
      },
      write: async (kind, intent, previous) => {
        guard();
        const old = read();
        if (kind === "create") check(!old, "write_uncertain", 503);
        else if (
          !old ||
          !previous ||
          previous.observation.etag !== old.etag ||
          old.block !== intent.block
        )
          throw new ConditionalRejection("prior_event_changed", 409);
        if (kind === "cancel")
          this.db.run("DELETE FROM fixture_focus_events WHERE id=?", id);
        else {
          const next = { ...intent, etag: '"' + crypto.randomUUID() + '"' };
          this.db.run(
            "INSERT OR REPLACE INTO fixture_focus_events VALUES(?,?)",
            id,
            JSON.stringify(next),
          );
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
      this.unavailable();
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
          location: i.physicalLocation ?? i.externalUrl,
          description: i.description,
          nativeConference: false,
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
