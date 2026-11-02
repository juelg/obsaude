// Minimal stand-in for the "obsidian" module so non-UI code can run under plain Node.
class Events {
  constructor() { this._h = {}; }
  on(n, f) { (this._h[n] ??= []).push(f); return {}; }
  trigger(n, ...a) { (this._h[n] || []).forEach((f) => f(...a)); }
}
module.exports = { Events };
