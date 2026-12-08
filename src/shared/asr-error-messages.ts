/**
 * ASR 错误码到 i18n key 的映射。
 *
 * 适配器只抛结构化 code；UI 负责翻译，避免把上游报文/密钥直接展示给用户。
 */
export function asrErrorKey(code: string | undefined): string {
  switch (code) {
    case 'not-allowed':
      return 'asr.errors.notAllowed';
    case 'service-not-allowed':
      return 'asr.errors.serviceNotAllowed';
    case 'network':
      return 'asr.errors.network';
    case 'no-speech':
      return 'asr.errors.noSpeech';
    case 'audio-capture':
      return 'asr.errors.audioCapture';
    case 'language-not-supported':
      return 'asr.errors.languageNotSupported';
    case 'language-pack-required':
      return 'asr.errors.languagePackRequired';
    case 'aborted':
    case 'canceled':
      return 'asr.errors.canceled';
    case 'unsupported':
    case 'webrtc-unsupported':
      return 'asr.errors.unsupported';
    case 'missing-key':
      return 'asr.errors.missingKey';
    case 'audio-too-large':
      return 'asr.errors.audioTooLarge';
    case 'audio-too-long':
      return 'asr.errors.audioTooLong';
    case 'format':
      return 'asr.errors.format';
    case 'upload-timeout':
      return 'asr.errors.uploadTimeout';
    case 'rate-limit':
      return 'asr.errors.rateLimit';
    case 'unavailable':
      return 'asr.errors.unavailable';
    case 'invalid-response':
      return 'asr.errors.invalidResponse';
    case 'missing-bridge':
      return 'asr.errors.missingBridge';
    case 'invalid-bridge':
      return 'asr.errors.invalidBridge';
    case 'connection-failed':
      return 'asr.errors.connectionFailed';
    case 'unauthorized':
      return 'asr.errors.unauthorized';
    case 'server':
    case 'http':
    case 'start-failed':
    case 'unknown':
    default:
      return 'asr.errors.unknown';
  }
}
