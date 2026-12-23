// Everyone starts with Pip as their picture, coloured from their account so it
// stays the same on every device and through a change of name.
const HUES = [78, 40, 18, 350, 325, 285, 255, 222, 200, 178, 155, 110];

export function pipColours(id: string): { bird: string; back: string } {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  hash = Math.imul(hash ^ (hash >>> 15), 0x9e3779b1) >>> 8; // similar ids should not look alike
  const hue = HUES[hash % HUES.length]!;
  // Half are a light Pip on a dark ground, half the other way round.
  return Math.floor(hash / HUES.length) % 2
    ? { bird: `hsl(${hue} 42% 20%)`, back: `hsl(${hue} 52% 70%)` }
    : { bird: `hsl(${hue} 58% 72%)`, back: `hsl(${hue} 32% 23%)` };
}
