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
  return JOIN_TEMPLATES[i]!.replace("{name}", name);
}

export const JOIN_TEMPLATE_COUNT = JOIN_TEMPLATES.length;
