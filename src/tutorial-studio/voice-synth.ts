import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_ENGLISH_VOICE = 'en-US-AvaNeural';
export const DEFAULT_ENGLISH_RATE = '-2%';

export const DEFAULT_HEBREW_VOICE = 'he-IL-HilaNeural';
export const DEFAULT_HEBREW_RATE = '-4%';

// Backward compatibility alias for existing callers
export const DEFAULT_TUTORIAL_VOICE = DEFAULT_ENGLISH_VOICE;
export const DEFAULT_TUTORIAL_VOICE_RATE = DEFAULT_ENGLISH_RATE;

export type SupportedLanguage = 'en' | 'he';
export type TtsEngineName = 'edge-tts' | 'piper' | 'silent';

export interface CommandSpec {
  command: string;
  argsPrefix: string[];
}

export interface PiperModelSpec {
  modelPath: string;
  configPath?: string;
}

export interface SynthesizeVoiceOptions {
  narrationText: string;
  outputWavPath: string;
  durationSeconds?: number;
  voice?: string;
  rate?: string;
  language?: SupportedLanguage;
  preferredEngine?: TtsEngineName;
  allowFallbackToPiper?: boolean;
  allowSilentFallback?: boolean;
}

export interface TtsSynthesisResult {
  engine: TtsEngineName;
  voice: string;
  durationSeconds: number;
  outputWavPath: string;
}

export class TtsSynthesisError extends Error {
  public readonly engine?: string;
  public readonly causeDetails?: unknown;

  constructor(message: string, options?: { engine?: string; cause?: unknown }) {
    super(message);
    this.name = 'TtsSynthesisError';
    this.engine = options?.engine;
    this.causeDetails = options?.cause;
  }
}

export interface TtsProvider {
  readonly name: TtsEngineName;
  isAvailable(language?: SupportedLanguage): boolean;
  synthesize(options: SynthesizeVoiceOptions): TtsSynthesisResult;
}

/**
 * Detects whether the text contains Hebrew characters.
 */
export function detectLanguage(text: string): SupportedLanguage {
  return /[\u0590-\u05FF]/.test(text) ? 'he' : 'en';
}

/**
 * Phonetic pronunciation overrides for Renaski brand, core features, and methodology terms.
 * Resolves English loanwords and brand names inside Hebrew narration so neural engines
 * (e.g. he-IL-HilaNeural and Piper Noa) pronounce them seamlessly with natural cadence.
 */
export function applyPronunciationOverrides(text: string, language: SupportedLanguage): string {
  if (language === 'he') {
    let result = text;

    // 1. Career Master with Hebrew prefixes (ל, ב, מ, כ, ה)
    result = result.replace(/(^|[\s"'(])([לבמכה]?)-?Career\s+Master\b/gi, (_match, lead, prefix) => {
      return `${lead}${prefix ? `${prefix}` : ''}קרייר מאסטר`;
    });

    // 2. Interview Prep with Hebrew prefixes
    result = result.replace(/(^|[\s"'(])([לבמכה]?)-?Interview\s+Prep\b/gi, (_match, lead, prefix) => {
      return `${lead}${prefix ? `${prefix}` : ''}אינטרוויו פרפ`;
    });

    // 3. Renaski with Hebrew prefixes
    result = result.replace(/(^|[\s"'(])([לבמכה]?)-?Renaski\b/gi, (_match, lead, prefix) => {
      return `${lead}${prefix ? `${prefix}` : ''}רנאסקי`;
    });

    // 4. STAR method / STAR stories with Hebrew prefixes
    result = result.replace(/(^|[\s"'(])([לבמכה]?)-?STAR\b/g, (_match, lead, prefix) => {
      return `${lead}${prefix ? `${prefix}` : ''}סטאר`;
    });

    return result;
  }

  return text;
}

/**
 * Resolves the edge-tts executable across system PATH, virtual environments, Anaconda, Homebrew,
 * and direct Python module execution.
 */
export function resolveEdgeTtsCommand(): CommandSpec | null {
  // 1. Explicit environment variable overrides
  const envPath = process.env.EDGE_TTS_PATH || process.env.RENASKI_EDGE_TTS_BIN;
  if (envPath && fs.existsSync(envPath)) {
    return { command: envPath, argsPrefix: [] };
  }

  // 2. PATH resolution
  try {
    const whichOut = execFileSync('which', ['edge-tts'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (whichOut && fs.existsSync(whichOut)) {
      return { command: whichOut, argsPrefix: [] };
    }
  } catch {
    // Continue checking candidate paths
  }

  // 3. Known installation locations on macOS / Linux
  const home = os.homedir();
  const candidateBins = [
    path.join(home, 'anaconda3', 'bin', 'edge-tts'),
    path.join(home, 'miniconda3', 'bin', 'edge-tts'),
    path.join(home, '.local', 'bin', 'edge-tts'),
    '/opt/homebrew/bin/edge-tts',
    '/usr/local/bin/edge-tts',
  ];

  for (const binPath of candidateBins) {
    if (fs.existsSync(binPath)) {
      return { command: binPath, argsPrefix: [] };
    }
  }

  // 4. Fallback to Python module execution (python3 -m edge_tts)
  const candidatePythons = [
    process.env.PYTHON_PATH,
    path.join(home, 'anaconda3', 'bin', 'python3'),
    path.join(home, 'miniconda3', 'bin', 'python3'),
    '/Library/Frameworks/Python.framework/Versions/3.13/bin/python3',
    'python3',
  ].filter(Boolean) as string[];

  for (const pyPath of candidatePythons) {
    try {
      if (pyPath.startsWith('/') && !fs.existsSync(pyPath)) {
        continue;
      }
      execFileSync(pyPath, ['-c', 'import edge_tts'], { stdio: 'ignore' });
      return { command: pyPath, argsPrefix: ['-m', 'edge_tts'] };
    } catch {
      // Not installed in this python runtime
    }
  }

  return null;
}

/**
 * Resolves the Piper neural TTS binary and corresponding ONNX voice model.
 */
export function resolvePiperCommand(language: SupportedLanguage): { command: string; modelSpec: PiperModelSpec } | null {
  // 1. Locate piper binary
  let piperBin: string | null = null;
  const envPiper = process.env.PIPER_TTS_PATH || process.env.RENASKI_PIPER_BIN;
  if (envPiper && fs.existsSync(envPiper)) {
    piperBin = envPiper;
  } else {
    try {
      const whichOut = execFileSync('which', ['piper'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (whichOut && fs.existsSync(whichOut)) {
        piperBin = whichOut;
      }
    } catch {
      // Continue searching
    }

    if (!piperBin) {
      const home = os.homedir();
      const candidateBins = [
        path.join(home, '.local', 'bin', 'piper'),
        '/opt/homebrew/bin/piper',
        '/usr/local/bin/piper',
      ];
      for (const c of candidateBins) {
        if (fs.existsSync(c)) {
          piperBin = c;
          break;
        }
      }
    }
  }

  if (!piperBin) {
    return null;
  }

  // 2. Locate ONNX model for the requested language
  const home = os.homedir();
  const modelDirs = [
    process.env.PIPER_MODELS_DIR,
    path.join(home, '.local', 'share', 'piper', 'models'),
  ].filter(Boolean) as string[];

  const modelFilename = language === 'he' ? 'he_IL-noa-medium.onnx' : 'en_US-lessac-medium.onnx';
  const subdirs = language === 'he' ? ['piper-he-noa', 'he_IL-noa-medium', ''] : ['piper-en-lessac', 'en_US-lessac-medium', ''];

  for (const dir of modelDirs) {
    for (const sub of subdirs) {
      const candidate = path.join(dir, sub, modelFilename);
      if (fs.existsSync(candidate)) {
        const jsonCandidate = `${candidate}.json`;
        return {
          command: piperBin,
          modelSpec: {
            modelPath: candidate,
            configPath: fs.existsSync(jsonCandidate) ? jsonCandidate : undefined,
          },
        };
      }
    }
  }

  return null;
}

/**
 * Edge-TTS Provider: High-fidelity neural voice synthesis via Microsoft Edge Read Aloud endpoints.
 */
export class EdgeTtsProvider implements TtsProvider {
  public readonly name: TtsEngineName = 'edge-tts';

  public isAvailable(): boolean {
    return resolveEdgeTtsCommand() !== null;
  }

  public synthesize(options: SynthesizeVoiceOptions): TtsSynthesisResult {
    const spec = resolveEdgeTtsCommand();
    if (!spec) {
      throw new TtsSynthesisError('Edge-TTS executable could not be resolved.', { engine: this.name });
    }

    const language = options.language ?? detectLanguage(options.narrationText);
    const voice = options.voice ?? (language === 'he' ? DEFAULT_HEBREW_VOICE : DEFAULT_ENGLISH_VOICE);
    const rate = options.rate ?? (language === 'he' ? DEFAULT_HEBREW_RATE : DEFAULT_ENGLISH_RATE);
    const processedText = applyPronunciationOverrides(options.narrationText, language);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-edge-tts-'));
    const tmpMp3 = path.join(tmpDir, 'speech.mp3');

    try {
      // Must pass rate with = sign (e.g. --rate=-2%) to prevent argparse from parsing negative numbers as unknown flags
      const args = [
        ...spec.argsPrefix,
        '--voice',
        voice,
        `--rate=${rate}`,
        '--text',
        processedText,
        '--write-media',
        tmpMp3,
      ];

      execFileSync(spec.command, args, { stdio: 'pipe' });

      if (!fs.existsSync(tmpMp3) || fs.statSync(tmpMp3).size < 100) {
        throw new Error(`Edge-TTS produced an empty or invalid audio file at ${tmpMp3}`);
      }

      const duration = postProcessAudioWithFfmpeg(tmpMp3, options.outputWavPath, options.durationSeconds);
      return {
        engine: this.name,
        voice,
        durationSeconds: duration,
        outputWavPath: options.outputWavPath,
      };
    } catch (err) {
      throw new TtsSynthesisError(`Edge-TTS synthesis failed: ${err instanceof Error ? err.message : String(err)}`, {
        engine: this.name,
        cause: err,
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

/**
 * Piper TTS Provider: Fully local neural fallback using Piper ONNX models.
 */
export class PiperTtsProvider implements TtsProvider {
  public readonly name: TtsEngineName = 'piper';

  public isAvailable(language?: SupportedLanguage): boolean {
    return resolvePiperCommand(language ?? 'en') !== null;
  }

  public synthesize(options: SynthesizeVoiceOptions): TtsSynthesisResult {
    const language = options.language ?? detectLanguage(options.narrationText);
    const piper = resolvePiperCommand(language);
    if (!piper) {
      throw new TtsSynthesisError(`Piper TTS or required voice model for ${language} could not be resolved.`, {
        engine: this.name,
      });
    }

    const processedText = applyPronunciationOverrides(options.narrationText, language);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-piper-tts-'));
    const tmpWav = path.join(tmpDir, 'piper-raw.wav');

    try {
      const args = ['--model', piper.modelSpec.modelPath, '--output_file', tmpWav];
      if (piper.modelSpec.configPath) {
        args.push('--config', piper.modelSpec.configPath);
      }

      execFileSync(piper.command, args, {
        input: processedText,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      if (!fs.existsSync(tmpWav) || fs.statSync(tmpWav).size < 100) {
        throw new Error(`Piper produced an empty or invalid audio file at ${tmpWav}`);
      }

      const duration = postProcessAudioWithFfmpeg(tmpWav, options.outputWavPath, options.durationSeconds);
      return {
        engine: this.name,
        voice: path.basename(piper.modelSpec.modelPath),
        durationSeconds: duration,
        outputWavPath: options.outputWavPath,
      };
    } catch (err) {
      throw new TtsSynthesisError(`Piper TTS synthesis failed: ${err instanceof Error ? err.message : String(err)}`, {
        engine: this.name,
        cause: err,
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

/**
 * Silent Fallback Provider: Pure Node.js PCM WAV generator without external dependencies.
 * Used strictly when allowSilentFallback is explicitly enabled (e.g. unit tests or headless test environments).
 */
export class SilentFallbackProvider implements TtsProvider {
  public readonly name: TtsEngineName = 'silent';

  public isAvailable(): boolean {
    return true;
  }

  public synthesize(options: SynthesizeVoiceOptions): TtsSynthesisResult {
    const dur = Math.max(0.5, options.durationSeconds ?? 1);
    writeSilentWavBuffer(options.outputWavPath, dur);
    return {
      engine: this.name,
      voice: 'silent',
      durationSeconds: dur,
      outputWavPath: options.outputWavPath,
    };
  }
}

/**
 * Post-processes an audio file to a standard 16-bit 44.1kHz mono PCM WAV with EBU R128 loudness normalization.
 * If targetDurationSeconds > 0, apads/cuts to the exact target duration.
 * If targetDurationSeconds is 0 or undefined, preserves the natural spoken duration.
 */
function postProcessAudioWithFfmpeg(inputAudioPath: string, outputWavPath: string, targetDurationSeconds?: number): number {
  const filterChain = ['loudnorm=I=-16:TP=-1.5:LRA=11'];
  const ffmpegArgs = ['-y', '-i', inputAudioPath];

  if (targetDurationSeconds && targetDurationSeconds > 0) {
    filterChain.push(`apad=whole_dur=${targetDurationSeconds}`);
    ffmpegArgs.push('-af', filterChain.join(','));
    ffmpegArgs.push('-t', String(targetDurationSeconds));
  } else {
    ffmpegArgs.push('-af', filterChain.join(','));
  }

  ffmpegArgs.push('-ar', '44100', '-ac', '1', outputWavPath);

  try {
    execFileSync('ffmpeg', ffmpegArgs, { stdio: 'pipe' });
  } catch {
    // If ffmpeg fails, attempt direct copy if input is already wav
    if (inputAudioPath.endsWith('.wav')) {
      fs.copyFileSync(inputAudioPath, outputWavPath);
    } else {
      throw new Error(`Failed to process audio with ffmpeg: input=${inputAudioPath}`);
    }
  }

  return probeWavDurationSeconds(outputWavPath);
}

/**
 * Probes the duration of an audio file using ffprobe, falling back to WAV header size calculation.
 */
export function probeWavDurationSeconds(filePath: string): number {
  try {
    const out = execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
    const parsed = Number.parseFloat(out);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  } catch {
    // Fall back to WAV file size math for 44.1kHz 16-bit mono
    try {
      const stats = fs.statSync(filePath);
      const dataSize = Math.max(0, stats.size - 44);
      const seconds = dataSize / (44100 * 2);
      if (seconds > 0) {
        return Math.round(seconds * 100) / 100;
      }
    } catch {
      // Ignore
    }
  }
  return 1;
}

/**
 * Unified entry point for tutorial narration synthesis.
 *
 * Routing logic:
 * 1. Resolves Edge-TTS as the primary high-fidelity engine (he-IL-HilaNeural / en-US-AvaNeural).
 * 2. If Edge-TTS is unavailable or fails, falls back to Piper local ONNX neural TTS if installed and allowed.
 * 3. Never silently falls back to macOS say / Samantha.
 * 4. Fails with TtsSynthesisError unless allowSilentFallback: true is explicitly requested.
 */
export function synthesizeSpeech(options: SynthesizeVoiceOptions): TtsSynthesisResult {
  const {
    narrationText,
    preferredEngine = 'edge-tts',
    allowFallbackToPiper = true,
    allowSilentFallback = false,
  } = options;

  const language = options.language ?? detectLanguage(narrationText);
  const edgeProvider = new EdgeTtsProvider();
  const piperProvider = new PiperTtsProvider();
  const silentProvider = new SilentFallbackProvider();

  // Primary: Try Edge-TTS (or preferredEngine)
  if (preferredEngine === 'edge-tts' && edgeProvider.isAvailable()) {
    try {
      return edgeProvider.synthesize(options);
    } catch (edgeErr) {
      if (!allowFallbackToPiper && !allowSilentFallback) {
        throw edgeErr;
      }
    }
  }

  // Secondary: Optional local Piper neural fallback
  if (allowFallbackToPiper && piperProvider.isAvailable(language)) {
    try {
      return piperProvider.synthesize(options);
    } catch (piperErr) {
      if (!allowSilentFallback) {
        throw piperErr;
      }
    }
  }

  // Tertiary: Silent fallback (only when explicitly allowed)
  if (allowSilentFallback) {
    return silentProvider.synthesize(options);
  }

  throw new TtsSynthesisError(
    `Neural TTS narration synthesis failed. Edge-TTS is the preferred engine (he-IL-HilaNeural / en-US-AvaNeural). ` +
      `Robotic legacy voices (such as macOS 'say' / Samantha) are strictly disabled to preserve tutorial quality. ` +
      `Please ensure edge-tts is installed and accessible in PATH or via EDGE_TTS_PATH.`,
    { engine: 'edge-tts' },
  );
}

/**
 * Generates a valid 16-bit 44.1kHz mono PCM silent WAV file without external binaries.
 * Ensures tests and studio fallback work reliably even on minimal CI runners lacking ffmpeg.
 */
export function writeSilentWavBuffer(filePath: string, durationSeconds: number, sampleRate = 44100): void {
  const numChannels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const totalSamples = Math.max(1, Math.round(durationSeconds * sampleRate));
  const dataSize = totalSamples * numChannels * bytesPerSample;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 28);
  buffer.writeUInt16LE(numChannels * bytesPerSample, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  fs.writeFileSync(filePath, buffer);
}
