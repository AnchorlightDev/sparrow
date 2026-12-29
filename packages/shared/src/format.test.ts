import { describe, expect, it } from "vitest";
import { AUTOMOD_DEFAULT, linkProblem } from "./automod";
import { NAMED_LINK, UNDERLINE, applyFormat, lineOf, plainText, type Format } from "./format";

describe("lines", () => {
  it("knows headings and lists from how they start", () => {
    expect(lineOf("# Big news")).toEqual({ kind: "heading", level: 1, text: "Big news" });
    expect(lineOf("### Small")).toMatchObject({ level: 3 });
    for (const t of ["- milk", "* milk", "\u2022 milk"]) expect(lineOf(t), t).toEqual({ kind: "bullet", indent: 0, text: "milk" });
    expect(lineOf("  - oats")).toMatchObject({ indent: 1 });
    expect(lineOf("7. seven")).toEqual({ kind: "number", indent: 0, n: 7, text: "seven" });
    expect(lineOf("2) two")).toMatchObject({ n: 2 });
  });
  it("leaves ordinary lines alone", () => {
    for (const t of ["#general", "#1 fan", "#### four", "# ", "-5 degrees", "2026. What a year", "3.5 metres", "*stars*", "**bold** words", "-", "", "- "]) expect(lineOf(t), t).toBeNull();
  });
});

describe("named links", () => {
  const read = (t: string) => { const m = NAMED_LINK.exec(t); return m && [m[1], m[2]]; };
  it("only opens web pages", () => {
    expect(read("see [the guide](https://example.com/a) now")).toEqual(["the guide", "https://example.com/a"]);
    expect(read("[Wren](https://en.wikipedia.org/wiki/Wren_(bird))")).toEqual(["Wren", "https://en.wikipedia.org/wiki/Wren_(bird)"]);
    for (const t of ["[x](javascript:alert(1))", "[x](data:text/html,a)", "[x](example.com)", "[](https://example.com)", "[x] (https://example.com)", "[x](https://)"]) expect(read(t), t).toBeNull();
  });
  it("cannot be used to slip past the link filter", () => {
    const only = { ...AUTOMOD_DEFAULT, linkMode: "all" as const, allowedSites: ["good.com"] }, listed = { ...AUTOMOD_DEFAULT, blockedSites: ["bad.com"] };
    for (const t of ["[a](https://good.com)", "[a](https://good.com/x)[b](https://good.com/y)"]) expect(linkProblem(t, only), t).toBeNull();
    for (const t of ["[a](https://bad.com)", "[a](https://good.com/x)[b](https://bad.com/y)", "[https://good.com](https://bad.com)", "https://good.com/[b](https://bad.com/y)", "https://good.com/x)[b](https://bad.com)", "[a](https://good.com(a).bad.com/)"]) expect(linkProblem(t, only), t).toMatch(/only links/);
    for (const t of ["[a](https://bad.com)", "[a](https://good.com/x)[b](https://bad%2ecom/y)"]) expect(linkProblem(t, listed), t).toMatch(/not allowed/);
  });
  it("stays quick on odd text", () => {
    for (const t of ["[".repeat(24_000), "[a](https://".repeat(2_000), "[a](https://a(".repeat(1_700), `[a](https://${"a".repeat(24_000)}`, "*a".repeat(12_000), "__a ".repeat(6_000)]) {
      const from = performance.now(); NAMED_LINK.exec(t); plainText(t); linkProblem(t, AUTOMOD_DEFAULT); expect(performance.now() - from, t.slice(0, 8)).toBeLessThan(500);
    }
  });
});

describe("underlining", () => {
  it("needs a pair of marks around whole words", () => {
    expect(UNDERLINE.exec("so __very *good*__ news")?.[1]).toBe("very *good*");
    for (const t of ["snake__case__name", "__ __a", "____", "__open"]) expect(UNDERLINE.exec(t), t).toBeNull();
  });
  it("cannot freeze the app with a long message", () => {
    // Messages are read a piece at a time, looking through what is left after each one.
    const from = performance.now();
    for (let left = "`x` __a ".repeat(3_000); left; left = left.slice(8)) UNDERLINE.exec(left);
    expect(performance.now() - from).toBeLessThan(1_500);
  });
});

describe("a preview", () => {
  it("has the words without the marks", () => {
    expect(plainText("# Now on **Android**\n\n> *Try* it ~~later~~ __today__")).toBe("Now on Android\n\nTry it later today");
    expect(plainText("Read [the guide](https://example.com/a_b_c)")).toBe("Read the guide");
    expect(plainText("```\na * b * c\n```")).not.toContain("```");
  });
  it("keeps marks that are not formatting", () => {
    for (const t of ["2 * 3", "snake_case_name", "#general", "a `", "https://example.com/a_b_c", ":big_smile_face:"]) expect(plainText(t), t).toBe(t);
    expect(plainText("use `**x**` here")).toBe("use **x** here");
  });
});

describe("the format buttons", () => {
  // < and >> stand for what is selected.
  const run = (t: string, f: Format) => { const from = t.indexOf("<"), to = t.indexOf(">>") - 1; const r = applyFormat({ text: t.replace("<", "").replace(">>", ""), from, to }, f); return `${r.text.slice(0, r.from)}<${r.text.slice(r.from, r.to)}>>${r.text.slice(r.to)}`; };
  it("adds a mark, and takes it off again", () => {
    expect(run("a <word>> here", "bold")).toBe("a **<word>>** here");
    expect(run("a **<word>>** here", "bold")).toBe("a <word>> here");
    expect(run("a <**word**>> here", "bold")).toBe("a <word>> here");
    expect(run("<word>>", "italic")).toBe("*<word>>*");
    expect(run("**<word>>**", "italic")).toBe("***<word>>***");
    expect(run("***<word>>***", "italic")).toBe("**<word>>**");
    expect(run("***<word>>***", "bold")).toBe("*<word>>*");
    expect(run("a <word >>b", "strike")).toBe("a ~~<word>>~~ b");
    expect(run("a <>>", "bold")).toBe("a **<>>**");
  });
  it("marks each line of its own", () => {
    expect(run("<one\n\n- two>>", "bold")).toBe("<**one**\n\n- **two**>>");
  });
  it("starts and clears whole lines", () => {
    expect(run("<News>>\nmore", "heading")).toBe("<# News>>\nmore");
    expect(run("<# News>>\nmore", "heading")).toBe("<News>>\nmore");
    expect(run("Ne<>>ws", "heading")).toBe("# News<>>");
    expect(run("a\n<b\n\nc>>", "numbers")).toBe("a\n<1. b\n\n2. c>>");
    expect(run("<1. b\n2. c>>", "bullets")).toBe("<- b\n- c>>");
    expect(run("<- b>>", "quote")).toBe("<> - b>>");
    expect(run("<>>", "bullets")).toBe("- <>>");
  });
  it("makes a link ready for its address", () => {
    expect(run("see <this>>", "link")).toBe("see [this](<https://>>)");
    expect(run("see <https://example.com>>", "link")).toBe("see [<>>](https://example.com)");
    expect(run("<>>", "link")).toBe("[<>>](https://)");
  });
});

describe("the line buttons at the very start", () => {
  it("do not add a blank line when the message begins with one", () => {
    expect(applyFormat({ text: "\nabc", from: 0, to: 0 }, "heading").text).toBe("# \nabc");
  });
});
