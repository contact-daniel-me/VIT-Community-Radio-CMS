import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  MINDFUL_AUDIO_MESSAGES,
  formatMindfulAudioMessage,
  resolveUserName,
  getRandomMindfulAudioMessage,
  getLastMindfulAudioMessageIndex,
  resetLastMindfulAudioMessageIndex,
} from '@/utils/mindfulAudioMessages';

const ROOT = path.resolve(__dirname, '../../');

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

describe('Mindfulness-Inspired Audio Loading Messages (Feature Spec 47)', () => {
  const audioPlayerTsx = readSrc('src/components/AudioPlayer.tsx');
  const mindfulMessagesTs = readSrc('src/utils/mindfulAudioMessages.ts');

  beforeEach(() => {
    resetLastMindfulAudioMessageIndex();
  });

  describe('1. Predefined Collection Requirements', () => {
    it('verifies module source exists and is non-empty', () => {
      expect(mindfulMessagesTs).toContain('MINDFUL_AUDIO_MESSAGES');
    });

    it('contains at least 30 unique mindfulness messages', () => {
      expect(MINDFUL_AUDIO_MESSAGES.length).toBeGreaterThanOrEqual(30);
      const uniqueTemplates = new Set(MINDFUL_AUDIO_MESSAGES);
      expect(uniqueTemplates.size).toBe(MINDFUL_AUDIO_MESSAGES.length);
    });

    it('every single message explicitly mentions the word "audio"', () => {
      MINDFUL_AUDIO_MESSAGES.forEach((msg, idx) => {
        const mentionsAudio = msg.toLowerCase().includes('audio');
        expect(
          mentionsAudio,
          `Message at index ${idx} must mention "audio": "${msg}"`
        ).toBe(true);
      });
    });

    it('every message includes the {name} placeholder for personalization', () => {
      MINDFUL_AUDIO_MESSAGES.forEach((msg, idx) => {
        expect(
          msg.includes('{name}'),
          `Message at index ${idx} must contain '{name}' placeholder: "${msg}"`
        ).toBe(true);
      });
    });

    it('messages emphasize mindfulness, breathing, patience, or waiting', () => {
      const mindfulnessKeywords = [
        'breath',
        'breathe',
        'breathing',
        'patient',
        'patience',
        'relax',
        'calm',
        'peace',
        'peaceful',
        'inhale',
        'exhale',
        'jaw',
        'shoulders',
        'pause',
        'quiet',
        'mindful',
        'silence',
        'center',
        'present',
        'smile',
        'eyes',
        'wait',
        'waiting',
        'ready',
        'sigh',
        'soften',
        'gaze',
        'rest',
        'slow',
        'rush',
        'let go',
      ];

      MINDFUL_AUDIO_MESSAGES.forEach((msg, idx) => {
        const lower = msg.toLowerCase();
        const hasMindfulnessKeyword = mindfulnessKeywords.some((kw) => lower.includes(kw));
        expect(
          hasMindfulnessKeyword,
          `Message at index ${idx} should have mindfulness keywords: "${msg}"`
        ).toBe(true);
      });
    });
  });

  describe('2. User Name Personalization & Graceful Fallback', () => {
    it('dynamically inserts the user name into the message template', () => {
      const template = '{name}, waiting makes you patient. Breathing makes you peaceful. Your audio is getting ready.';
      const personalized = formatMindfulAudioMessage(template, 'Daniel');
      expect(personalized).toBe('Daniel, waiting makes you patient. Breathing makes you peaceful. Your audio is getting ready.');
    });

    it('gracefully renders without user name if name is unavailable or null', () => {
      const template = '{name}, take a deep breath… and another one. Your audio is almost ready. Probably.';
      const withoutName = formatMindfulAudioMessage(template, null);
      expect(withoutName).toBe('Take a deep breath… and another one. Your audio is almost ready. Probably.');
      expect(withoutName.startsWith(',')).toBe(false);
      expect(withoutName.charAt(0)).toBe('T');
    });

    it('gracefully handles empty string, undefined, or whitespace-only name', () => {
      const template = '{name}, relax. Your audio is getting ready. For once, you don\'t have to do anything.';
      expect(formatMindfulAudioMessage(template, '')).toBe('Relax. Your audio is getting ready. For once, you don\'t have to do anything.');
      expect(formatMindfulAudioMessage(template, undefined)).toBe('Relax. Your audio is getting ready. For once, you don\'t have to do anything.');
      expect(formatMindfulAudioMessage(template, '   ')).toBe('Relax. Your audio is getting ready. For once, you don\'t have to do anything.');
    });

    it('formats every predefined message gracefully both with and without a name', () => {
      MINDFUL_AUDIO_MESSAGES.forEach((template) => {
        // With name
        const withName = formatMindfulAudioMessage(template, 'Sakshi');
        expect(withName).toContain('Sakshi');
        expect(withName.toLowerCase()).toContain('audio');

        // Without name
        const noName = formatMindfulAudioMessage(template, null);
        expect(noName).not.toContain('{name}');
        expect(noName.startsWith(',')).toBe(false);
        expect(noName.startsWith(' ')).toBe(false);
        expect(noName.charAt(0)).toBe(noName.charAt(0).toUpperCase());
        expect(noName.toLowerCase()).toContain('audio');
      });
    });
  });

  describe('3. Display Name Resolution (resolveUserName)', () => {
    it('extracts first name from full names', () => {
      expect(resolveUserName('Daniel')).toBe('Daniel');
      expect(resolveUserName('Bhadra S Nair')).toBe('Bhadra');
      expect(resolveUserName('John Doe')).toBe('John');
    });

    it('strips honorary "RJ " prefix', () => {
      expect(resolveUserName('RJ Sriganth')).toBe('Sriganth');
      expect(resolveUserName('rj devika')).toBe('Devika');
    });

    it('handles email addresses cleanly', () => {
      expect(resolveUserName('radiohost@vit.ac.in')).toBe('Radiohost');
      expect(resolveUserName('john.doe@gmail.com')).toBe('John.doe');
    });

    it('returns null for empty, undefined, or whitespace names', () => {
      expect(resolveUserName(null)).toBeNull();
      expect(resolveUserName(undefined)).toBeNull();
      expect(resolveUserName('')).toBeNull();
      expect(resolveUserName('   ')).toBeNull();
    });
  });

  describe('4. Consecutive Non-Repetition Across Loading Sessions', () => {
    it('updates lastMessageIndex after picking a message', () => {
      expect(getLastMindfulAudioMessageIndex()).toBe(-1);
      getRandomMindfulAudioMessage('Daniel');
      const firstIdx = getLastMindfulAudioMessageIndex();
      expect(firstIdx).toBeGreaterThanOrEqual(0);
      expect(firstIdx).toBeLessThan(MINDFUL_AUDIO_MESSAGES.length);
    });

    it('never selects the same message consecutively across 100 sessions', () => {
      let previousIndex = -1;
      for (let i = 0; i < 100; i++) {
        getRandomMindfulAudioMessage('Daniel');
        const currentIndex = getLastMindfulAudioMessageIndex();
        expect(
          currentIndex,
          `Session ${i} selected same message index consecutively: ${currentIndex}`
        ).not.toBe(previousIndex);
        previousIndex = currentIndex;
      }
    });
  });

  describe('5. AudioPlayer Component Integration', () => {
    it('imports mindful message utilities in AudioPlayer.tsx', () => {
      expect(audioPlayerTsx).toContain("from '@/utils/mindfulAudioMessages'");
      expect(audioPlayerTsx).toContain('getRandomMindfulAudioMessage');
      expect(audioPlayerTsx).toContain('resolveUserName');
    });

    it('safely accesses AuthContext to retrieve the logged-in user profile', () => {
      expect(audioPlayerTsx).toContain('AuthContext');
      expect(audioPlayerTsx).toContain('useContext(AuthContext)');
    });

    it('supports optional userName prop on AudioPlayer', () => {
      expect(audioPlayerTsx).toContain('userName?: string');
      expect(audioPlayerTsx).toContain('resolvedName');
    });

    it('initializes loading message in component state for stability throughout loading session', () => {
      expect(audioPlayerTsx).toContain('const [loadingMessage, setLoadingMessage]');
      expect(audioPlayerTsx).toContain('getRandomMindfulAudioMessage(resolvedName)');
    });

    it('replaces hardcoded "Preparing audio..." with the personalized loadingMessage state', () => {
      expect(audioPlayerTsx).not.toContain('<p className="small muted">Preparing audio...</p>');
      expect(audioPlayerTsx).toContain('{loadingMessage}');
      expect(audioPlayerTsx).toContain('<p className="small muted">{loadingMessage}</p>');
    });

    it('preserves layout, styles, and playback logic without intrusive extra DOM components', () => {
      expect(audioPlayerTsx).toContain('if (!url) return <p className="small muted">{loadingMessage}</p>;');
      expect(audioPlayerTsx).toContain('cms-audio-player-wrap');
      expect(audioPlayerTsx).toContain('cms-waveform-equalizer');
    });
  });
});
