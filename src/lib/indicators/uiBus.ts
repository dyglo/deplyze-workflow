export interface IndicatorSettingsTarget {
  paneId: string;
  instanceId: string;
}

type ModalListener = (cmd: { type: 'open-catalog'; paneId?: string } | { type: 'open-settings'; target: IndicatorSettingsTarget }) => void;

const modalListeners = new Set<ModalListener>();

export function subscribeIndicatorModalCommands(listener: ModalListener): () => void {
  modalListeners.add(listener);
  return () => {
    modalListeners.delete(listener);
  };
}

export function requestOpenIndicatorsModal(paneId?: string): void {
  for (const fn of modalListeners) {
    try {
      fn({ type: 'open-catalog', paneId });
    } catch {
      // ignore
    }
  }
}

export function requestOpenIndicatorSettings(paneId: string, instanceId: string): void {
  for (const fn of modalListeners) {
    try {
      fn({ type: 'open-settings', target: { paneId, instanceId } });
    } catch {
      // ignore
    }
  }
}
