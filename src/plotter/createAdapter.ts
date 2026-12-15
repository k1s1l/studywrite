import type { PlotterAdapter } from './PlotterAdapter';
import { MockPlotterAdapter } from './MockPlotterAdapter';

/**
 * Единственное место, где выбирается драйвер плоттера (переменная PLOTTER_ADAPTER).
 * Для реального устройства: создайте класс, реализующий PlotterAdapter, и добавьте case ниже.
 */
export function createAdapter(name: string): PlotterAdapter {
  switch (name) {
    case 'mock':
      return new MockPlotterAdapter({ msPerPath: 2 });
    default:
      throw new Error(`Неизвестный адаптер плоттера "${name}". Зарегистрируйте его в src/plotter/createAdapter.ts`);
  }
}
