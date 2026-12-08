import { translate } from '@/shared/i18n';

type PermissionState = 'pending' | 'granted' | 'denied' | 'unsupported' | 'error';

function setStatus(state: PermissionState, text: string) {
  const element = document.getElementById('status');
  if (!element) return;
  element.dataset.state = state;
  element.textContent = text;
}

function mapError(error: unknown): {
  state: PermissionState;
  key: string;
  vars?: Record<string, string>;
} {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return { state: 'denied', key: 'micPermission.denied' };
  }
  if (name === 'NotFoundError') {
    return { state: 'error', key: 'micPermission.noDevice' };
  }
  return {
    state: 'error',
    key: 'micPermission.failed',
    vars: { message: error instanceof Error ? error.message : String(error) },
  };
}

async function requestPermission() {
  if (
    typeof navigator === 'undefined' ||
    typeof navigator.mediaDevices?.getUserMedia !== 'function'
  ) {
    setStatus('unsupported', translate('micPermission.unsupported'));
    return;
  }

  setStatus('pending', translate('micPermission.requesting'));
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    setStatus('granted', translate('micPermission.granted'));
  } catch (error) {
    const mapped = mapError(error);
    setStatus(mapped.state, translate(mapped.key, mapped.vars));
  }
}

function init() {
  const title = document.getElementById('title');
  const description = document.getElementById('description');
  const hint = document.getElementById('hint');
  const retry = document.getElementById('retry');
  const close = document.getElementById('close');

  if (title) title.textContent = translate('micPermission.title');
  if (description) description.textContent = translate('micPermission.description');
  if (hint) hint.textContent = translate('micPermission.hint');
  if (retry) {
    retry.textContent = translate('micPermission.retry');
    retry.addEventListener('click', () => void requestPermission());
  }
  if (close) {
    close.textContent = translate('micPermission.close');
    close.addEventListener('click', () => window.close());
  }

  void requestPermission();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
}
