/**
 * 浏览器 Web Speech 识别适配器。
 *
 * 通过依赖注入拿到 SpeechRecognition 构造器，便于在 jsdom 中回放事件。
 * 默认强制本机识别（processLocally = true）；在线识别只能由调用方显式选择，
 * 本适配器不会静默降级。
 */

export type BrowserSpeechAvailability =
  'available' | 'downloadable' | 'downloading' | 'unavailable';

export interface BrowserSpeechResultAlternative {
  transcript: string;
  confidence?: number;
}

export interface BrowserSpeechResult {
  isFinal: boolean;
  length: number;
  [index: number]: BrowserSpeechResultAlternative;
}

export interface BrowserSpeechResultEvent {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: BrowserSpeechResult;
  };
}

export interface BrowserSpeechErrorEvent {
  error: string;
  message?: string;
}

export interface BrowserSpeechRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally?: boolean;
  onresult: ((event: BrowserSpeechResultEvent) => void) | null;
  onerror: ((event: BrowserSpeechErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export interface BrowserSpeechRecognitionConstructor {
  new (): BrowserSpeechRecognition;
  available?: (options: {
    langs: string[];
    processLocally: boolean;
  }) => Promise<BrowserSpeechAvailability>;
  install?: (options: { langs: string[]; processLocally: boolean }) => Promise<boolean>;
}

export type BrowserSpeechErrorCode =
  | 'unsupported'
  | 'not-allowed'
  | 'service-not-allowed'
  | 'network'
  | 'no-speech'
  | 'audio-capture'
  | 'language-not-supported'
  | 'language-pack-required'
  | 'aborted'
  | 'start-failed'
  | 'unknown';

export class BrowserSpeechError extends Error {
  constructor(
    readonly code: BrowserSpeechErrorCode,
    message: string,
    readonly availability?: BrowserSpeechAvailability,
  ) {
    super(message);
    this.name = 'BrowserSpeechError';
  }
}

export interface BrowserSpeechSessionHandlers {
  onInterim?: (text: string) => void;
  onFinal?: (text: string) => void;
  onError?: (error: BrowserSpeechError) => void;
  onEnd?: () => void;
}

export interface BrowserSpeechSession {
  stop(): void;
  cancel(): void;
}

export interface BrowserSpeechAdapterOptions {
  language?: string;
  /** 默认 true：只在本机识别；false 才会把音频交给浏览器在线服务。 */
  processLocally?: boolean;
  /** 测试注入点；缺省从全局读 SpeechRecognition / webkitSpeechRecognition。 */
  getConstructor?: () => BrowserSpeechRecognitionConstructor | undefined;
  getDefaultLanguage?: () => string;
}

function globalConstructor(): BrowserSpeechRecognitionConstructor | undefined {
  const scope = globalThis as unknown as {
    SpeechRecognition?: BrowserSpeechRecognitionConstructor;
    webkitSpeechRecognition?: BrowserSpeechRecognitionConstructor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
}

/** 当前环境是否提供浏览器语音识别构造器（实时语音对话依赖）。 */
export function isBrowserSpeechSupported(): boolean {
  return globalConstructor() !== undefined;
}

function thrownName(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'name' in error) {
    const name = (error as { name?: unknown }).name;
    if (typeof name === 'string') return name;
  }
  return 'unknown';
}

function thrownMessage(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return String(error ?? 'unknown');
}

function defaultLanguage(): string {
  return typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-US';
}

export function mapBrowserSpeechError(raw: string, message?: string): BrowserSpeechError {
  const detail = message ?? raw;
  switch (raw) {
    case 'NotAllowedError':
      return new BrowserSpeechError('not-allowed', detail);
    case 'not-allowed':
      return new BrowserSpeechError('not-allowed', detail);
    case 'service-not-allowed':
      return new BrowserSpeechError('service-not-allowed', detail);
    case 'network':
      return new BrowserSpeechError('network', detail);
    case 'no-speech':
      return new BrowserSpeechError('no-speech', detail);
    case 'audio-capture':
      return new BrowserSpeechError('audio-capture', detail);
    case 'language-not-supported':
    case 'phrases-not-supported':
      return new BrowserSpeechError('language-not-supported', detail);
    case 'aborted':
      return new BrowserSpeechError('aborted', detail);
    default:
      return new BrowserSpeechError('unknown', detail);
  }
}

export class BrowserSpeechAdapter {
  private readonly language: string;
  private readonly processLocally: boolean;
  private readonly getConstructor: () => BrowserSpeechRecognitionConstructor | undefined;

  constructor(options: BrowserSpeechAdapterOptions = {}) {
    this.language = options.language ?? (options.getDefaultLanguage ?? defaultLanguage)();
    this.processLocally = options.processLocally ?? true;
    this.getConstructor = options.getConstructor ?? globalConstructor;
  }

  get supported(): boolean {
    return this.getConstructor() !== undefined;
  }

  get isLocalOnly(): boolean {
    return this.processLocally;
  }

  async checkAvailability(
    language: string = this.language,
    processLocally: boolean = this.processLocally,
  ): Promise<BrowserSpeechAvailability> {
    const ctor = this.getConstructor();
    if (!ctor) return 'unavailable';
    if (!ctor.available) return 'available';
    try {
      return await ctor.available({ langs: [language], processLocally });
    } catch {
      return 'unavailable';
    }
  }

  async installLanguagePack(
    language: string = this.language,
  ): Promise<{ success: boolean; error?: BrowserSpeechError }> {
    const ctor = this.getConstructor();
    if (!ctor) {
      return {
        success: false,
        error: new BrowserSpeechError('unsupported', '当前浏览器不支持语音识别'),
      };
    }
    if (!ctor.install) {
      return {
        success: false,
        error: new BrowserSpeechError('language-pack-required', '当前浏览器不支持安装语音语言包'),
      };
    }
    try {
      const success = await ctor.install({ langs: [language], processLocally: true });
      return success
        ? { success: true }
        : {
            success: false,
            error: new BrowserSpeechError('language-pack-required', '语言包安装失败'),
          };
    } catch (error) {
      const mapped = mapBrowserSpeechError(thrownName(error), thrownMessage(error));
      return { success: false, error: mapped };
    }
  }

  async start(handlers: BrowserSpeechSessionHandlers = {}): Promise<BrowserSpeechSession> {
    const ctor = this.getConstructor();
    if (!ctor) {
      throw new BrowserSpeechError('unsupported', '当前浏览器不支持语音识别');
    }

    const availability = await this.checkAvailability();
    if (availability === 'unavailable') {
      throw new BrowserSpeechError(
        'service-not-allowed',
        this.processLocally ? '本机语音识别不可用' : '浏览器语音识别不可用',
        availability,
      );
    }
    if (this.processLocally && availability !== 'available') {
      throw new BrowserSpeechError(
        'language-pack-required',
        availability === 'downloading' ? '语言包正在下载' : '需要先安装语音语言包',
        availability,
      );
    }

    const recognition = new ctor();
    recognition.lang = this.language;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.processLocally = this.processLocally;

    let finalText = '';
    let ended = false;
    let canceled = false;
    let failed = false;

    const finish = () => {
      if (ended) return;
      ended = true;
      handlers.onEnd?.();
    };

    recognition.onresult = (event) => {
      if (canceled) return;
      let interim = '';
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (!result) continue;
        const transcript = result[0]?.transcript ?? '';
        if (result.isFinal) {
          finalText += transcript;
          handlers.onFinal?.(transcript);
        } else {
          interim += transcript;
        }
      }
      if (interim) handlers.onInterim?.(`${finalText}${interim}`);
    };

    recognition.onerror = (event) => {
      if (canceled) return;
      failed = true;
      handlers.onError?.(mapBrowserSpeechError(event.error, event.message));
    };

    recognition.onend = () => {
      finish();
    };

    try {
      recognition.start();
    } catch (error) {
      const mapped = mapBrowserSpeechError(thrownName(error), thrownMessage(error));
      throw new BrowserSpeechError('start-failed', mapped.message);
    }

    return {
      stop: () => {
        if (canceled || ended || failed) return;
        recognition.stop();
      },
      cancel: () => {
        if (canceled || ended) return;
        canceled = true;
        try {
          recognition.abort();
        } finally {
          finish();
        }
      },
    };
  }
}
