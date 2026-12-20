// Colour themes shared by the page card, side panel, settings and recorder.
// Backgrounds stay a calm dark slate; only the accent colour changes.
var VT_THEMES = {
  ocean: { name: "Ocean Blue", a: "#3b82f6", a2: "#60a5fa", light: "#93c5fd", h1: "#1d4ed8", h2: "#0ea5e9", on: "#ffffff" },
  emerald: { name: "Emerald Night", a: "#10b981", a2: "#34d399", light: "#6ee7b7", h1: "#047857", h2: "#10b981", on: "#04261c" },
  teal: { name: "Teal", a: "#14b8a6", a2: "#0d9488", light: "#5eead4", h1: "#0f3d3a", h2: "#0f766e", on: "#ffffff" },
  blue: { name: "Blue", a: "#3b82f6", a2: "#2563eb", light: "#93c5fd", h1: "#172554", h2: "#1d4ed8", on: "#ffffff" },
  orange: { name: "Orange", a: "#f97316", a2: "#ea580c", light: "#fdba74", h1: "#431407", h2: "#c2410c", on: "#ffffff" },
  gold: { name: "Black & Gold", a: "#eab308", a2: "#ca8a04", light: "#fde047", h1: "#0c0a09", h2: "#3f2d06", on: "#111111" },
};
function vtThemeVars(id) {
  const t = VT_THEMES[id] || VT_THEMES.ocean;
  return `--a:${t.a};--a2:${t.a2};--al:${t.light};--h1:${t.h1};--h2:${t.h2};--on:${t.on};`;
}
