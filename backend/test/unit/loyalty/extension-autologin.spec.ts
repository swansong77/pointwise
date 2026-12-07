import { existsSync } from "fs";
import { join } from "path";

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
// The extension lives outside backend/: this suite runs in a full checkout and skips inside the backend container.
const dir = join(__dirname, "../../../../extension/src");
const present = existsSync(join(dir, "autologin.ts"));
const al: any = present ? require(join(dir, "autologin")) : {};
const maybe = present ? describe : describe.skip;

/** A tiny page: inputs with a type, a form, whether they show, and the events they received. */
class Input {
  value = "";
  events: string[] = [];
  constructor(public type: string, public form: unknown = "f1", public offsetWidth = 100, public disabled = false, public readOnly = false) {}
  dispatchEvent(e: { type: string }) {
    this.events.push(e.type);
    return true;
  }
}
const page = (...inputs: Input[]) => ({ querySelectorAll: () => inputs });
const ok = (body: unknown, status = 200) => async () => ({ ok: status < 300, status, json: async () => body });

maybe("extension auto-login (ADR-036)", () => {
  it("fills the sign-in field before the password in the same form, as typing would", () => {
    const search = new Input("text", "search");
    const user = new Input("email");
    const hidden = new Input("hidden");
    const pw = new Input("password");
    const r = al.fillLoginForm("me@example.test", "s3cret", page(search, user, hidden, pw));
    expect(r).toEqual({ filled: true });
    expect([user.value, pw.value, search.value]).toEqual(["me@example.test", "s3cret", ""]);
    expect(user.events).toEqual(["input", "change"]);
  });

  it("skips hidden, disabled and read-only fields; reports a page without a form or without a name field", () => {
    expect(al.fillLoginForm("a", "b", page(new Input("text"), new Input("password", "f1", 0)))).toEqual({ filled: false, reason: "No sign-in form is showing on this page." });
    const pw = new Input("password");
    const r = al.fillLoginForm("a", "b", page(new Input("text", "f1", 100, true), new Input("text", "f1", 100, false, true), pw));
    expect(r.filled).toBe(true);
    expect(r.reason).toMatch(/Only the password field/);
    expect(pw.value).toBe("b");
  });

  it("uses the value setter of the field's prototype when there is one (React pages)", () => {
    const seen: string[] = [];
    class Proto {
      set value(v: string) {
        seen.push(v);
      }
    }
    const user = Object.assign(Object.create(Proto.prototype), { type: "text", form: "f1", offsetWidth: 1, events: [] as string[], dispatchEvent(e: { type: string }) { this.events.push(e.type); return true; } });
    const pw = new Input("password");
    al.fillLoginForm("name", "pw", page(user, pw));
    expect(seen).toEqual(["name"]);
  });

  it("only on the program's own site, over https", () => {
    expect(al.siteMatches("https://www.united.com/login", "united.com")).toBe(true);
    expect(al.siteMatches("https://united.com/", "www.united.com")).toBe(true);
    expect(al.siteMatches("http://www.united.com/login", "united.com")).toBe(false);
    expect(al.siteMatches("https://united.com.evil.example/", "united.com")).toBe(false);
    expect(al.siteMatches("https://notunited.com/", "united.com")).toBe(false);
    expect(al.siteMatches("not a url", "united.com")).toBe(false);
    expect(al.siteMatches(undefined, "united.com")).toBe(false);
    expect(al.siteMatches("https://united.com/", null)).toBe(false);
  });

  it("fetches with the token and explains every refusal", async () => {
    const calls: Array<[string, any]> = [];
    const f = (body: unknown, status = 200) => async (u: string, i: any) => {
      calls.push([u, i]);
      return ok(body, status)();
    };
    const good = await al.fetchCredential("https://pw.example", "tok", "acc 1", f({ login: "L", password: "P", login2: null, login3: null, site: "united.com" }));
    expect(good).toMatchObject({ ok: true, credential: { login: "L" } });
    expect(calls[0]).toEqual(["https://pw.example/api/v1/loyalty/ingest/credential/acc%201", { headers: { authorization: "Bearer tok" } }]);
    expect((await al.fetchCredential("s", "t", "a", f({}, 401))).message).toMatch(/token cannot fill sign-ins/);
    expect((await al.fetchCredential("s", "t", "a", f({}, 403))).message).toMatch(/Auto-login is off/);
    expect((await al.fetchCredential("s", "t", "a", f({}, 404))).message).toMatch(/No sign-in is stored/);
    expect((await al.fetchCredential("s", "t", "a", f({}, 500))).message).toBe("PointWise answered 500.");
    expect((await al.fetchCredential("s", "t", "a", f({ login: "" }))).message).toBe("PointWise sent no sign-in.");
    expect((await al.fetchCredential("s", "t", "a", async () => { throw new Error("down"); })).message).toBe("PointWise could not be reached.");
  });

  it("the whole flow: needs a tab, refuses another site, fills, and passes on what the page said", async () => {
    const cred = { login: "L", password: "P", login2: null, login3: null, site: "united.com" };
    const ran: unknown[] = [];
    const deps = (result: unknown) => ({ fetchFn: ok(cred), run: async (...a: unknown[]) => { ran.push(a); return result as any; } });
    expect(await al.autoFill("s", "t", "a", undefined, deps({ filled: true }))).toEqual({ ok: false, message: "Open the program’s sign-in page in this tab first." });
    const wrong = await al.autoFill("s", "t", "a", { id: 1, url: "https://phish.example/united" }, deps({ filled: true }));
    expect(wrong).toEqual({ ok: false, message: "This tab is not united.com over https, so the sign-in was not filled." });
    expect(ran).toEqual([]);
    expect(await al.autoFill("s", "t", "a", { id: 7, url: "https://www.united.com/login" }, deps({ filled: true }))).toEqual({ ok: true, message: "Filled. Check it and press the site’s Sign in button." });
    expect(ran[0]).toEqual([7, "L", "P"]);
    expect((await al.autoFill("s", "t", "a", { id: 7, url: "https://united.com/" }, deps({ filled: true, reason: "Only the password field was found" }))).message).toBe("Only the password field was found");
    expect(await al.autoFill("s", "t", "a", { id: 7, url: "https://united.com/" }, deps({ filled: false, reason: "No sign-in form is showing on this page." }))).toEqual({ ok: false, message: "No sign-in form is showing on this page." });
    expect((await al.autoFill("s", "t", "a", { id: 7, url: "https://united.com/" }, { fetchFn: ok(cred), run: async () => { throw new Error("x"); } })).message).toBe("The sign-in form could not be filled on this page.");
    expect((await al.autoFill("s", "t", "a", { id: 7, url: "https://united.com/" }, { fetchFn: ok({}, 403), run: async () => ({ filled: true }) })).ok).toBe(false);
    expect((await al.autoFill("s", "t", "a", { id: 7, url: "https://united.com/" }, { fetchFn: ok({ ...cred, site: null }), run: async () => ({ filled: true }) })).message).toMatch(/not the program’s site/);
  });
});
