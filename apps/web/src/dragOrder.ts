// Rearranging a list by dragging with a mouse. Each thing that can be picked up
// or dropped on gets the properties from spot(). Phones and keyboards use the
// Move up and Move down buttons instead, so every list here has those too.
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

export type Where = "before" | "after" | "into";
export interface Spot { kind: string; id: string; }
interface Options {
  drag?: boolean; // can be picked up
  takes?: string; // kinds that can be dropped above or below it, separated by spaces
  into?: string; // kinds that can be dropped inside it
}

const START = 6; // how far the mouse moves before it counts as a drag, so a click stays a click

export function useDragOrder(onDrop: (item: Spot, target: Spot, where: Where) => void) {
  const [item, setItem] = useState<Spot | null>(null);
  const [over, setOver] = useState<(Spot & { where: Where }) | null>(null);
  const drop = useRef(onDrop);
  drop.current = onDrop;

  function begin(e: ReactPointerEvent<HTMLElement>, kind: string, id: string) {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    const fromX = e.clientX, fromY = e.clientY;
    let started = false, target: (Spot & { where: Where }) | null = null;

    // The gaps between rows count as the nearest row, so letting go there still lands.
    const find = (x: number, y: number) => [0, -8, 8, -16, 16].reduce<(Spot & { where: Where }) | null | undefined>((found, nudge) => found !== undefined ? found : at(x, y, y + nudge), undefined) ?? null;
    const at = (x: number, y: number, probe: number) => {
      let el = document.elementFromPoint(x, probe)?.closest<HTMLElement>("[data-spot]") ?? null;
      for (; el; el = el.parentElement?.closest<HTMLElement>("[data-spot]") ?? null) {
        const split = el.dataset.takes?.split(" ").includes(kind), inside = el.dataset.into?.split(" ").includes(kind);
        if (!split && !inside) continue;
        if (el.dataset.spot === kind && el.dataset.spotId === id) return null; // back where it started
        const box = el.getBoundingClientRect();
        return { kind: el.dataset.spot!, id: el.dataset.spotId!, where: split ? (y < box.top + box.height / 2 ? "before" : "after") : "into" } as const;
      }
      return undefined; // nothing here takes it
    };
    const move = (ev: PointerEvent) => {
      if (!started) {
        if (Math.hypot(ev.clientX - fromX, ev.clientY - fromY) < START) return;
        started = true;
        setItem({ kind, id });
        document.body.classList.add("dragging");
      }
      const next = find(ev.clientX, ev.clientY);
      if (next?.kind !== target?.kind || next?.id !== target?.id || next?.where !== target?.where) { target = next; setOver(next); }
    };
    const end = (ev: PointerEvent | KeyboardEvent) => {
      if (ev instanceof KeyboardEvent && ev.key !== "Escape") return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("keydown", end, true);
      if (!started) return;
      document.body.classList.remove("dragging");
      setItem(null); setOver(null);
      // Letting go of the mouse is also a click on whatever was dragged. Swallow that one.
      const swallow = (click: MouseEvent) => { click.stopPropagation(); click.preventDefault(); };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, true), 0);
      if (ev.type === "pointerup" && target) drop.current({ kind, id }, { kind: target.kind, id: target.id }, target.where);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("keydown", end, true);
  }

  function spot(kind: string, id: string, { drag = false, takes, into }: Options = {}) {
    const here = over?.kind === kind && over.id === id;
    return {
      "data-spot": kind, "data-spot-id": id, "data-takes": takes, "data-into": into,
      "data-drop": here ? over.where : undefined,
      "data-moving": item?.kind === kind && item.id === id ? "" : undefined,
      "data-grab": drag ? "" : undefined,
      onPointerDown: drag ? (e: ReactPointerEvent<HTMLElement>) => begin(e, kind, id) : undefined
    };
  }

  return { spot, dragging: item };
}

// Where something lands in a list, given what it was dropped on.
export function placed<T>(list: T[], moved: T, target: T, where: Where): T[] {
  const rest = list.filter((x) => x !== moved);
  const at = rest.indexOf(target);
  if (at < 0) return [...rest, moved];
  rest.splice(where === "after" ? at + 1 : at, 0, moved);
  return rest;
}
