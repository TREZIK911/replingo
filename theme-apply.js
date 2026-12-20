// Applies the chosen colour theme to extension pages (side panel, settings, recorder).
(function () {
  const apply = (id) => {
    for (const part of vtThemeVars(id).split(";")) {
      const [k, v] = part.split(":");
      if (k && v) document.documentElement.style.setProperty(k, v);
    }
  };
  chrome.storage.sync.get({ theme: "ocean" }).then(({ theme }) => apply(theme)).catch(() => apply("ocean"));
  chrome.storage.onChanged.addListener((c, area) => area === "sync" && c.theme && apply(c.theme.newValue));
})();
