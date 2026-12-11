// Typed access to the Sparrow brand tokens. Import "./tokens.css" in the web client
// for the CSS custom properties, or use these values in native clients and build tools.
import tokens from "../tokens.json";

export const sparrowTokens = tokens;
export const brand = tokens.brand;
export const gradient = tokens.gradient;
export type SparrowTokens = typeof tokens;

export default sparrowTokens;
