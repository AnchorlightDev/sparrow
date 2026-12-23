// Random, friendly system messages announcing a new member. Pure and testable.

const JOIN_TEMPLATES = [
  "{name} just landed in the nest.",
  "Everyone welcome {name}!",
  "{name} flew in. Say hello!",
  "A new voice joins the flock: {name}.",
  "{name} has arrived.",
  "Look who just hatched: {name}.",
  "{name} joined the community. Make room on the perch.",
  "The flock grows. Welcome, {name}!",
  "{name} spread their wings and joined Sparrow.",
  "Fresh feathers in the chat: welcome {name}!"
];

export function joinMessage(name: string, rng: () => number = Math.random): string {
  const i = Math.min(JOIN_TEMPLATES.length - 1, Math.max(0, Math.floor(rng() * JOIN_TEMPLATES.length)));
  return JOIN_TEMPLATES[i]!.replace("{name}", () => name);
}

// The parts of a welcome message either side of the name, so the name can be
// made into a button. Null when the text is not a welcome message.
export function splitJoinMessage(text: string): { before: string; name: string; after: string } | null {
  // Most fixed text first, in case a name contains one of the shorter phrases.
  for (const template of [...JOIN_TEMPLATES].sort((a, b) => b.length - a.length)) {
    const [before, after] = template.split("{name}") as [string, string];
    if (text.length > before.length + after.length && text.startsWith(before) && text.endsWith(after)) {
      return { before, name: text.slice(before.length, text.length - after.length), after };
    }
  }
  return null;
}

export const JOIN_TEMPLATE_COUNT = JOIN_TEMPLATES.length;
