import type { OpenChartHandler } from './engine';

let current: { id: string; handler: OpenChartHandler } | null = null;

/** Der Editor meldet das geöffnete Muster an, damit der Abgleich Änderungen dorthin weitergibt. */
export function registerOpenChart(id: string, handler: OpenChartHandler): () => void {
  const entry = { id, handler };
  current = entry;
  return () => {
    if (current === entry) current = null;
  };
}

export function getOpenChart(id: string): OpenChartHandler | undefined {
  return current?.id === id ? current.handler : undefined;
}
