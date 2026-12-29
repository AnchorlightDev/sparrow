import type { KeyboardEvent, ReactNode, RefObject } from "react";
import { applyFormat, type Format } from "@sparrow/shared";
import { IconBullets, IconCode, IconHeading, IconLink, IconNumbers, IconQuote } from "./ui";

const BUTTONS: [Format, string, ReactNode][] = [
  ["bold", "Bold", <b>B</b>], ["italic", "Italic", <i>I</i>], ["strike", "Crossed out", <s>S</s>],
  ["heading", "Heading", <IconHeading />], ["bullets", "Bulleted list", <IconBullets />], ["numbers", "Numbered list", <IconNumbers />],
  ["quote", "Quote", <IconQuote />], ["code", "Code", <IconCode />], ["link", "Link", <IconLink />]
];

function format(box: HTMLTextAreaElement, kind: Format, onText: (text: string, at: number) => void) {
  const done = applyFormat({ text: box.value, from: box.selectionStart, to: box.selectionEnd }, kind);
  onText(done.text, done.to);
  requestAnimationFrame(() => { box.focus(); box.setSelectionRange(done.from, done.to); });
}

// Ctrl or Command with B or I. True if it was one of those.
export function formatKey(e: KeyboardEvent<HTMLTextAreaElement>, onText: (text: string, at: number) => void): boolean {
  const kind = ({ b: "bold", i: "italic" } as const)[e.key.toLowerCase()];
  if (!kind || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return false;
  e.preventDefault();
  format(e.currentTarget, kind, onText);
  return true;
}

export function FormatBar({ box, onText }: { box: RefObject<HTMLTextAreaElement>; onText: (text: string, at: number) => void }) {
  // Pressing a button must not take the selection, or a phone's keyboard, away from the box.
  return (
    <div className="format-bar" role="toolbar" aria-label="Formatting" onMouseDown={(e) => e.preventDefault()}>
      {BUTTONS.map(([kind, name, icon]) => <button key={kind} type="button" title={name} aria-label={name} onClick={() => box.current && format(box.current, kind, onText)}>{icon}</button>)}
    </div>
  );
}
