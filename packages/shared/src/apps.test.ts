import { describe, expect, it } from "vitest";
import { readAppPost, readGithub, webLink } from "./apps";

describe("what an app posts", () => {
  it("reads a message with a heading", () => {
    expect(readAppPost({ message: " Hi ", title: "Server is up", link: "https://example.com/a", colour: "#B5CF72" }))
      .toEqual({ content: "Hi", card: { title: "Server is up", link: "https://example.com/a", colour: "#B5CF72" } });
    expect(readAppPost({ title: "Only a title" })).toEqual({ content: "", card: { title: "Only a title", link: null, colour: null } });
  });
  it("takes the names other chat apps use for a message", () => {
    for (const key of ["message", "content", "text"]) expect(readAppPost({ [key]: "Hi" })).toEqual({ content: "Hi", card: null });
  });
  it("says what is wrong with anything else", () => {
    for (const bad of [null, "Hi", [], {}, { message: 5 }, { message: "  " }, { message: "Hi", title: "x".repeat(201) }, { title: "x", link: "javascript:alert(1)" }, { title: "x", colour: "red;" }, { message: "Hi", link: "https://a.au" }]) {
      expect(typeof readAppPost(bad), JSON.stringify(bad)).toBe("string");
    }
  });
  it("only accepts web links", () => {
    expect(webLink("https://example.com")).toBe("https://example.com/");
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "example.com", "", null, `https://a.au/${"x".repeat(1000)}`]) expect(webLink(bad)).toBeNull();
  });
});

describe("what GitHub sends", () => {
  const repository = { full_name: "ann/bird", html_url: "https://github.com/ann/bird" }, sender = { login: "ann" };
  it("lists what was pushed to a branch", () => {
    const commits = Array.from({ length: 7 }, (_, i) => ({ message: `Change ${i + 1}\n\nwhy`, author: { name: "Ann" } }));
    const post = readGithub("push", { repository, sender, ref: "refs/heads/main", compare: "https://github.com/ann/bird/compare", commits })!;
    expect(post.card).toMatchObject({ title: "ann/bird: 7 changes pushed to main", link: "https://github.com/ann/bird/compare" });
    expect(post.content).toBe("- Change 1 (Ann)\n- Change 2 (Ann)\n- Change 3 (Ann)\n- Change 4 (Ann)\n- Change 5 (Ann)\nand 2 more");
    expect(readGithub("push", { repository, sender, ref: "refs/tags/v1", commits })).toBeNull();
    expect(readGithub("push", { repository, sender, ref: "refs/heads/old", commits: [] })).toBeNull();
  });
  it("announces releases, issues and pull requests", () => {
    expect(readGithub("release", { action: "published", repository, sender, release: { name: "1.2", html_url: "https://github.com/r", body: "New" } })).toMatchObject({ content: "New", card: { title: "ann/bird: 1.2 released" } });
    expect(readGithub("release", { action: "edited", repository, sender, release: {} })).toBeNull();
    expect(readGithub("issues", { action: "opened", repository, sender, issue: { title: "It broke", body: "Help" } })!.card!.title).toBe("ann/bird: Issue opened by ann: It broke");
    expect(readGithub("pull_request", { action: "closed", repository, sender, pull_request: { title: "Fix", merged: true } })!.card!.title).toBe("ann/bird: Pull request merged by ann: Fix");
    expect(readGithub("pull_request", { action: "labeled", repository, sender, pull_request: {} })).toBeNull();
  });
  it("only mentions checks that failed, and copes with nonsense", () => {
    const run = (conclusion: string) => readGithub("workflow_run", { action: "completed", repository, sender, workflow_run: { name: "CI", head_branch: "main", conclusion } });
    expect(run("success")).toBeNull();
    expect(run("failure")!.card!.title).toBe("ann/bird: CI failed on main");
    for (const event of ["push", "release", "issues", "pull_request", "star", "constructor"]) for (const p of [null, 5, "x", {}]) expect(() => readGithub(event, p)).not.toThrow();
  });
});
