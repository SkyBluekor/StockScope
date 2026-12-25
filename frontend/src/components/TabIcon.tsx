// All glyphs share a 24-unit grid. The visible Korean label names the control.
const paths = {
  dashboard: "M3 10.5 12 3l9 7.5M5.2 9v10a1.5 1.5 0 0 0 1.5 1.5h3.1v-7h4.4v7h3.1a1.5 1.5 0 0 0 1.5-1.5V9",
  scanner: "M17.5 10.5a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM16 16l5 5M7 12l2.4-2.5 2 1.5L14 8",
  analysis: "M5 5v3m0 7v4M3 8h4v7H3ZM12 2v3m0 7v5M10 5h4v7h-4ZM19 7v4m0 7v4M17 11h4v7h-4Z",
  holdings: "M5 6.5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-10a2 2 0 0 1 2-2ZM8.5 6.5v-2A1.5 1.5 0 0 1 10 3h4a1.5 1.5 0 0 1 1.5 1.5v2M3 12q9 3 18 0M12 12.5V15",
  simulation: "M3 20.5h18M5 17v-4m6 4v-6m6 6V9M3 9l6-5 4 2 7-4m-4 0h4v4",
  summary: "M4 3.5h16v6H4ZM4 13.5h6v7H4Zm10 0h6v7h-6Z",
  forecast: "M3 19V5m0 14h18M6 14l4-5 4 3 6-8m-5 0h5v5",
  strategy: "M5 4v4m0 5v7M12 4v9m0 5v2M19 4v1m0 5v10M2.5 10.5a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M9.5 15.5a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M16.5 7.5a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0",
  ai: "M10 4Q11 12 18 13 11 14 10 22 9 14 2 13 9 12 10 4ZM18 2v6m-3-3h6",
  history: "M3 5v5h5M3.5 10a9 9 0 1 1 .8 6M12 7v5l3 2",
  candidates: "M8.5 6h12m-12 6h12m-12 6h12M3 6h.7M3 12h.7M3 18h.7",
  single: "M5 3h14v18l-7-4-7 4Z",
  series: "M3 20h18M5 16v-5h3v5m3 0V4h3v12m3 0V8h3v8",
  portfolio: "M19 7V4a1 1 0 0 0-1.3-1L5 6q-2 .5-2 2.5V18a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2H4m17 4h-5a2.5 2.5 0 0 0 0 5h5M17 13.5h.1",
  loss: "M3 5l7 7 4-4 7 8m-6 0h6v-6M3 20h18",
  improvement: "M3 7h17l-4-4m5 14H4l4 4M9 11l-3 3m9-1 3-3",
  historical: "M12 2 4 5v6q0 7 8 11 8-4 8-11V5ZM8 12l3 3 5-6",
  watch: "m12 2.7 2.9 6 6.6.9-4.8 4.7 1.2 6.5-5.9-3.1-5.9 3.1 1.2-6.5-4.8-4.7 6.6-.9Z",
  tracking: "M2 12h5l3-9 4 18 3-9h5",
  more: "M4 10a2 2 0 1 0 0 4 2 2 0 1 0 0-4M12 10a2 2 0 1 0 0 4 2 2 0 1 0 0-4M20 10a2 2 0 1 0 0 4 2 2 0 1 0 0-4",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5",
  moon: "M20.7 14A9 9 0 0 1 10 3.3 9 9 0 1 0 20.7 14Z",
  database: "M4 6a8 3.5 0 1 0 16 0 8 3.5 0 1 0-16 0Zm0 0v12a8 3.5 0 0 0 16 0V6M4 12a8 3.5 0 0 0 16 0",
} as const;

export default function TabIcon({name}: {name: keyof typeof paths}) {
  return <svg className="tab-icon" width="18" height="18" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true" focusable="false"><path d={paths[name]}/></svg>;
}
