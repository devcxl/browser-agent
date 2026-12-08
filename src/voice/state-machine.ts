/**
 * 纯语音模式状态机。
 *
 * idle → listening → recognizing → thinking → speaking → listening …
 * 朗读期间不收音；出错或退出回到 idle。
 */
export type VoiceModeState =
  | 'idle'
  | 'listening'
  | 'recognizing'
  | 'thinking'
  | 'speaking'
  | 'error';

export type VoiceModeEvent =
  | 'start'
  | 'speech-start'
  | 'interim'
  | 'final'
  | 'agent-start'
  | 'agent-idle'
  | 'speak-start'
  | 'speak-end'
  | 'interrupt'
  | 'stop'
  | 'error'
  | 'reset';

export function transitionVoiceMode(
  state: VoiceModeState,
  event: VoiceModeEvent,
): VoiceModeState {
  switch (event) {
    case 'start':
    case 'reset':
      return 'listening';
    case 'stop':
      return 'idle';
    case 'error':
      return 'error';
    case 'speech-start':
      return state === 'listening' ? 'recognizing' : state;
    case 'interim':
      return state === 'listening' || state === 'recognizing' ? 'recognizing' : state;
    case 'final':
    case 'agent-start':
      return state === 'listening' || state === 'recognizing' || state === 'thinking'
        ? 'thinking'
        : state;
    case 'agent-idle':
      return state === 'thinking' ? 'speaking' : state;
    case 'speak-start':
      return state === 'speaking' ? 'speaking' : state;
    case 'speak-end':
    case 'interrupt':
      return state === 'speaking' || state === 'thinking' ? 'listening' : state;
    default:
      return state;
  }
}

export const VOICE_MODE_ACTIVE_STATES: ReadonlySet<VoiceModeState> = new Set([
  'listening',
  'recognizing',
  'thinking',
  'speaking',
]);

export function isVoiceModeActive(state: VoiceModeState): boolean {
  return VOICE_MODE_ACTIVE_STATES.has(state);
}
