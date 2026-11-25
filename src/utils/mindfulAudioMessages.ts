/**
 * Predefined collection of personalized, playful, mindfulness-inspired audio loading messages.
 * Themes: playful mindfulness, deep breathing, patience, and waiting with subtle humor.
 * Every message explicitly mentions "audio".
 */

export const MINDFUL_AUDIO_MESSAGES: readonly string[] = [
  "{name}, waiting makes you patient. Breathing makes you peaceful. Your audio is getting ready.",
  "{name}, take a deep breath… and another one. Your audio is almost ready. Probably.",
  "{name}, breathe in. Breathe out. Your audio is doing the same thing. Well, almost.",
  "{name}, relax. Your audio is getting ready. For once, you don't have to do anything.",
  "{name}, inhale patience, exhale impatience. Your audio is on its way.",
  "{name}, take a deep breath. Your audio is loading, not your life decisions.",
  "{name}, relax your shoulders. Unclench your jaw. Your audio is almost ready.",
  "{name}, deep breaths! The audio isn't late. It's making an entrance.",
  "{name}, close your eyes for two seconds. Just kidding, your audio isn't ready yet.",
  "{name}, breathe. Relax. Don't refresh. Your audio knows what it's doing.",
  "{name}, inhale serenity, exhale the rush. Your audio is aligning its frequencies.",
  "{name}, take a calm breath. The best audio takes a moment to sound this good.",
  "{name}, pause and breathe. Good things come to those who wait for their audio.",
  "{name}, soften your gaze and let out a sigh. Your audio is tuning up.",
  "{name}, find your center. Your audio waves are gently gathering strength.",
  "{name}, a mindful pause never hurt anyone. Your audio will be with you shortly.",
  "{name}, slow down your thoughts. Your audio stream is flowing into place.",
  "{name}, inhale calm, exhale tension. Great audio is worth thirty seconds of peace.",
  "{name}, take this quiet second for yourself. Your audio is almost done warming up.",
  "{name}, breathe easy. Your audio is carefully fetching its sound waves.",
  "{name}, one mindful breath in, one mindful breath out. Your audio is right around the corner.",
  "{name}, embrace the silence for a heartbeat. Your audio is preparing to speak.",
  "{name}, let go of the rush. Your audio track is finding its rhythm.",
  "{name}, patience is a superpower. Your audio is nearly ready for your ears.",
  "{name}, breathe deeply and smile. Your audio is buffering with pure positive energy.",
  "{name}, drop your shoulders and relax. Your audio is doing its vocal warm-ups.",
  "{name}, rest your mind for a fleeting second. Your audio is on its way to you.",
  "{name}, take a mindful sip of water. Your audio will be ready by your next breath.",
  "{name}, present moment, wonderful moment. Your audio is getting tuned.",
  "{name}, breathe in calmness, breathe out doubt. Your audio is finishing up nicely.",
  "{name}, give yourself a gentle pause. Your audio is putting on its finishing touches.",
  "{name}, deep belly breath in... and out. Your audio is arriving smoothly.",
  "{name}, be here now. Your audio is just taking a mindful stretch before playback.",
  "{name}, center yourself. Every great radio broadcast starts with a breath and good audio.",
  "{name}, peace begins with a pause. Your audio is ready to shine in three, two...",
];

/**
 * Extracts a friendly display name from the user profile full name or email.
 * Strips honorary prefixes like "RJ " and handles emails gracefully.
 */
export function resolveUserName(fullName?: string | null): string | null {
  if (!fullName) return null;
  const trimmed = fullName.trim();
  if (!trimmed) return null;

  // Handle "RJ Name"
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('rj ')) {
    const afterRj = trimmed.slice(3).trim().split(/\s+/)[0];
    if (afterRj) return afterRj.charAt(0).toUpperCase() + afterRj.slice(1);
  }

  // Handle email addresses
  if (trimmed.includes('@')) {
    const local = trimmed.split('@')[0].trim();
    if (local) return local.charAt(0).toUpperCase() + local.slice(1);
  }

  // Use first name for a natural, friendly tone with proper capitalization
  const parts = trimmed.split(/\s+/);
  const raw = parts[0] || trimmed;
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : null;
}

/**
 * Formats a message template with the user's name, or renders it gracefully without a name.
 * If name is absent, leading "{name}, " is cleanly removed and the sentence is capitalized.
 */
export function formatMindfulAudioMessage(template: string, name?: string | null): string {
  const cleanName = name?.trim();
  if (cleanName) {
    return template.replace(/\{name\}/g, cleanName);
  }

  // Graceful fallback when name is unavailable:
  // Remove leading "{name}, " or "{name}!" or similar punctuation
  let withoutName = template
    .replace(/^\{name\}[,!:\s-]+/i, '')
    .replace(/\{name\}/gi, '')
    .trim();

  if (withoutName.length > 0) {
    withoutName = withoutName.charAt(0).toUpperCase() + withoutName.slice(1);
  }

  return withoutName;
}

// Module-level tracker to prevent showing the same message consecutively across loading sessions
let lastMessageIndex = -1;

export function getLastMindfulAudioMessageIndex(): number {
  return lastMessageIndex;
}

export function resetLastMindfulAudioMessageIndex(): void {
  lastMessageIndex = -1;
}

/**
 * Selects a random mindful audio loading message from the predefined collection.
 * Ensures the newly chosen message is never the same as the previous loading session.
 */
export function getRandomMindfulAudioMessage(name?: string | null): string {
  const total = MINDFUL_AUDIO_MESSAGES.length;
  if (total === 0) return 'Preparing audio...';
  if (total === 1) return formatMindfulAudioMessage(MINDFUL_AUDIO_MESSAGES[0], name);

  let nextIndex: number;
  // Prevent consecutive repetition
  do {
    nextIndex = Math.floor(Math.random() * total);
  } while (nextIndex === lastMessageIndex);

  lastMessageIndex = nextIndex;
  return formatMindfulAudioMessage(MINDFUL_AUDIO_MESSAGES[nextIndex], name);
}
