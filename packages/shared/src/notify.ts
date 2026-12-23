// What someone wants to be notified about. A thread follows its channel, a
// channel follows its nest, and a nest starts on the level below.
export const NOTIFY_LEVELS = ["all", "mentions", "none"] as const;
export type NotifyLevel = (typeof NOTIFY_LEVELS)[number];
export const isNotifyLevel = (v: unknown): v is NotifyLevel => NOTIFY_LEVELS.includes(v as NotifyLevel);

// Owners hear about everything, including who joins, until they choose otherwise.
export const startingLevel = (owner: boolean): NotifyLevel => (owner ? "all" : "mentions");
