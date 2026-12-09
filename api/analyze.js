/**
 * Fraud Shield: VoiceGuard — Speed Layer 3 Serverless Analyzer
 * Vercel CommonJS Serverless Function using native Node fetch (zero npm deps).
 * Calls Gemini 2.5 Flash REST API and falls back cleanly to local scoring if unavailable.
 */

const HOOK_RULES = [
  { pattern: /\baccident\b/i, label: 'Emergency / Accident Claim', weight: 22 },
  { pattern: /\bhospital\b|\bicu\b|\bemergency ward\b/i, label: 'Medical / Hospital Crisis', weight: 20 },
  { pattern: /\bpolice\b|\barrest\b|\bcbi\b|\bstation\b|\bcyber crime\b/i, label: 'Authority / Police Threat', weight: 22 },
  { pattern: /\bdon'?t tell anyone\b|\bdo not tell anyone\b|\bkeep it secret\b|\bdon'?t tell mom\b|\bdon'?t tell dad\b/i, label: 'Secrecy Pressure ("Keep It Secret")', weight: 26 },
  { pattern: /\bstay on the line\b|\bdon'?t hang up\b|\bdo not hang up\b|\bkeep talking\b/i, label: 'Isolation ("Stay On The Line")', weight: 22 },
  { pattern: /\bupi\b|\bgpay\b|\bphonepe\b|\bpaytm\b|\bqr code\b/i, label: 'Instant Digital Payment (UPI)', weight: 22 },
  { pattern: /\bsend money\b|\bsend cash\b|\btransfer money\b|\btransfer now\b|\bpay right now\b|\bsend.*right now\b/i, label: 'Immediate Money Demand', weight: 26 },
  { pattern: /\burgent\b|\bimmediately\b|\bright now\b|\bminutes\b|\bhurry\b/i, label: 'Artificial Time Pressure / Panic', weight: 15 }
];

const TRAP_QUESTIONS = [
  'Ask them: What did we eat together last Sunday?',
  'Ask them: What is our family nickname for your cousin?',
  'Ask them: What color is the front gate at our home?',
  'Ask them: Which market or temple did we visit together last month?',
  'Ask them: Where do we keep the spare keys at home?',
  'Ask them: What sweet dish did we make for our last family festival?'
];

const SUPPORTED_AUDIO_MIMES = new Set([
  'audio/wav',
  'audio/mp3',
  'audio/mpeg',
  'audio/aiff',
  'audio/aac',
  'audio/ogg',
  'audio/flac',
  'audio/mp4',
  'audio/webm'
]);

function normalizeMimeType(rawMime) {
  if (!rawMime || typeof rawMime !== 'string') return '';
  const base = rawMime.split(';')[0].trim().toLowerCase();
  if (base === 'audio/x-wav' || base === 'audio/wave') return 'audio/wav';
  if (base === 'audio/x-m4a' || base === 'audio/m4a') return 'audio/mp4';
  if (base === 'audio/mp3') return 'audio/mpeg';
  return SUPPORTED_AUDIO_MIMES.has(base) ? base : '';
}

function readJsonBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return Promise.resolve(req.body);
  }
  if (typeof req.body === 'string') {
    try {
      return Promise.resolve(JSON.parse(req.body));
    } catch {
      return Promise.resolve({});
    }
  }
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 5 * 1024 * 1024) {
        data = data.slice(0, 5 * 1024 * 1024);
      }
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function pickTrapQuestion(transcript) {
  const text = (transcript || '').toLowerCase();
  if (text.includes('hospital') || text.includes('accident')) {
    return 'Ask them: What is our family nickname for your cousin, and what did we eat last Sunday?';
  }
  if (text.includes('police') || text.includes('secret')) {
    return 'Ask them: Where do we keep the spare keys at home?';
  }
  const idx = Math.abs((transcript || '').length) % TRAP_QUESTIONS.length;
  return TRAP_QUESTIONS[idx];
}

function runLocalFallback(payload, fallbackReason) {
  const transcript = String(payload.transcript || '').trim();
  const metrics = payload.metrics || {};
  const silenceFloorPct = Number(metrics.silenceFloorPct || 0);
  const unnaturalPauseCount = Number(metrics.unnaturalPauseCount || 0);
  const maxPauseGapMs = Number(metrics.maxPauseGapMs || 0);
  const energyFlatnessPct = Number(metrics.energyFlatnessPct || 0);

  const detectedHookTactics = [];
  let hookScore = 0;

  for (const rule of HOOK_RULES) {
    const match = transcript.match(rule.pattern);
    if (match) {
      detectedHookTactics.push(`${rule.label} ("${match[0]}")`);
      hookScore += rule.weight;
    }
  }

  const acousticFlags = [];
  let acousticScore = 0;

  if (silenceFloorPct >= 55) {
    acousticFlags.push(
      `Digital Silence Floor (${Math.round(silenceFloorPct)}% of pauses hit near-zero digital silence instead of natural call background)`
    );
    acousticScore += silenceFloorPct >= 75 ? 24 : 15;
  }

  if (unnaturalPauseCount >= 1 || maxPauseGapMs >= 550) {
    acousticFlags.push(
      `Unnatural AI Turn-Taking Gaps (${unnaturalPauseCount} abrupt gaps detected, longest ${Math.round(maxPauseGapMs)} ms)`
    );
    acousticScore += unnaturalPauseCount >= 2 || maxPauseGapMs >= 850 ? 22 : 12;
  }

  if (energyFlatnessPct >= 62) {
    acousticFlags.push(
      `Flat Vocal Energy (${Math.round(energyFlatnessPct)}% monotonic loudness instead of shaky natural emotion)`
    );
    acousticScore += energyFlatnessPct >= 75 ? 16 : 10;
  }

  const totalScore = Math.min(99, hookScore + acousticScore);

  let riskLevel = 'Safe';
  if (totalScore >= 58 || (detectedHookTactics.length >= 2 && acousticFlags.length >= 1) || detectedHookTactics.length >= 3) {
    riskLevel = 'High Risk';
  } else if (totalScore >= 28 || detectedHookTactics.length >= 1 || acousticFlags.length >= 2) {
    riskLevel = 'Caution';
  }

  let confidence = 68;
  if (riskLevel === 'High Risk') {
    confidence = Math.min(97, Math.max(82, 70 + Math.round(totalScore * 0.28)));
  } else if (riskLevel === 'Caution') {
    confidence = Math.min(84, Math.max(66, 55 + Math.round(totalScore * 0.4)));
  } else {
    confidence = Math.min(94, Math.max(76, 92 - totalScore));
  }

  let plainEnglishReason =
    'Voice rhythm and background sound look natural, with no urgent money or secrecy phrases heard.';

  if (riskLevel === 'High Risk') {
    if (detectedHookTactics.length > 0 && acousticFlags.length > 0) {
      plainEnglishReason =
        'This call combines classic scam panic words (urgent money, emergency, or secrecy) with robotic pauses and dead-flat background silence seen in AI voice clones.';
    } else if (detectedHookTactics.length > 0) {
      plainEnglishReason =
        'The caller is pushing urgent panic, secrecy, or immediate UPI payment. Real relatives in danger will let you call back and verify.';
    } else {
      plainEnglishReason =
        'The voice audio has unnatural dead silence gaps and flat robotic energy typical of an AI cloned voice. Verify before trusting.';
    }
  } else if (riskLevel === 'Caution') {
    plainEnglishReason =
      'Some warning signs were noticed in the voice rhythm or words. Pause and ask a personal family question before sending any money.';
  }

  return {
    riskLevel,
    confidence,
    plainEnglishReason,
    detectedHookTactics,
    acousticFlags,
    recommendedTrapQuestion: pickTrapQuestion(transcript),
    engine: 'local-fallback',
    fallbackReason
  };
}

function buildGeminiPrompt(payload) {
  const metrics = payload.metrics || {};
  const transcript = String(payload.transcript || '').trim() || '(No live transcript provided; listen directly to the attached audio)';
  const source = String(payload.source || 'live-mic');

  return [
    'You are Fraud Shield: Kavach Voice, protecting elderly users in India from Stage 02 "The Hook" relative-impersonation and AI voice-cloning scams.',
    'The attached audio recording may contain a two-way phone call between a Caller and a Recipient.',
    'IMPORTANT SPEAKER SEPARATION RULE: Evaluate ONLY the Caller\'s behavior, voice, and manipulation tactics (such as fake relative emergencies, hospital or accident urgency, secrecy pressure, or immediate money/UPI demands). Do NOT penalize or score the Recipient\'s shock, confusion, or emotional reactions as scam indicators.',
    'Analyze the attached audio recording (if provided) together with the browser acoustic telemetry and any live speech transcript.',
    '',
    'Look specifically for TWO categories of Caller scam evidence:',
    '1. Vocal cloning & synthetic artifacts: abnormally dead digital silence floor between words, abrupt AI chunk-generation pauses (>500ms gaps), flat monotonic loudness/prosody despite claimed emotional emergency, or synthetic vocoder sound.',
    '2. Stage 02 "The Hook" psychological coercion by the Caller: fake accident/hospital/police crisis, secrecy pressure ("don\'t tell anyone", "keep it secret"), isolation ("stay on the line"), or instant payment demands ("UPI", "send money right now", "urgent").',
    '',
    'Important rules:',
    '- Flag "High Risk" if the Caller uses Stage 02 Hook manipulation tactics (fake relative emergency, hospital/accident urgency, secrecy, or immediate payment demand) OR exhibits strong AI voice-cloning artifacts.',
    '- If this sounds like a calm, normal family conversation without panic, secrecy, payment demands, or synthetic silence/pause anomalies, return riskLevel "Safe".',
    '- Write plainEnglishReason in 1-2 short, calm, non-technical sentences for a panicked 70-year-old parent in India.',
    '- Provide one specific recommendedTrapQuestion starting with "Ask them:" that an AI scammer cannot answer (e.g., family meal, home detail, nickname).',
    '- Ensure confidence is an integer from 0 to 100.',
    '',
    `Source: ${source}`,
    `Transcript: "${transcript}"`,
    'Measured Web Audio Telemetry (250ms windows):',
    `- Digital Silence Floor (% of pause frames near digital zero): ${Number(metrics.silenceFloorPct || 0)}%`,
    `- Unnatural AI Pause Gaps detected: ${Number(metrics.unnaturalPauseCount || 0)} (longest gap: ${Number(metrics.maxPauseGapMs || 0)} ms)`,
    `- Vocal Energy Flatness: ${Number(metrics.energyFlatnessPct || 0)}%`,
    `- Clip Duration: ${Number(metrics.durationSec || 5)} seconds`,
    '',
    'Return valid JSON matching the requested schema.'
  ].join('\n');
}

function sanitizeGeminiResult(parsed, payload) {
  const validLevels = ['Safe', 'Caution', 'High Risk'];
  const riskLevel = validLevels.includes(parsed.riskLevel) ? parsed.riskLevel : 'Caution';
  const confidenceNum = Number(parsed.confidence);
  const confidence = Number.isFinite(confidenceNum)
    ? Math.max(0, Math.min(100, Math.round(confidenceNum)))
    : 75;

  const plainEnglishReason =
    typeof parsed.plainEnglishReason === 'string' && parsed.plainEnglishReason.trim()
      ? parsed.plainEnglishReason.trim()
      : 'Check the caller carefully before sending any money.';

  const detectedHookTactics = Array.isArray(parsed.detectedHookTactics)
    ? parsed.detectedHookTactics.map((item) => String(item).trim()).filter(Boolean).slice(0, 8)
    : [];

  const acousticFlags = Array.isArray(parsed.acousticFlags)
    ? parsed.acousticFlags.map((item) => String(item).trim()).filter(Boolean).slice(0, 8)
    : [];

  const recommendedTrapQuestion =
    typeof parsed.recommendedTrapQuestion === 'string' && parsed.recommendedTrapQuestion.trim()
      ? parsed.recommendedTrapQuestion.trim()
      : pickTrapQuestion(payload.transcript);

  return {
    riskLevel,
    confidence,
    plainEnglishReason,
    detectedHookTactics,
    acousticFlags,
    recommendedTrapQuestion,
    engine: 'gemini-3.5-flash-lite',
    fallbackReason: null
  };
}

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.end(JSON.stringify({ error: 'Method not allowed. Use POST.' }));
    return;
  }

  const payload = await readJsonBody(req);
  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey || !apiKey.trim()) {
    const fallback = runLocalFallback(payload, 'GEMINI_API_KEY is not configured');
    res.statusCode = 200;
    res.end(JSON.stringify(fallback));
    return;
  }

  const parts = [];
  const rawBase64 = typeof payload.audioBase64 === 'string' ? payload.audioBase64.trim() : '';
  const cleanMime = normalizeMimeType(payload.mimeType);

  if (rawBase64 && cleanMime && rawBase64.length < 4 * 1024 * 1024) {
    const stripped = rawBase64.includes(',') ? rawBase64.split(',').pop() : rawBase64;
    if (stripped) {
      parts.push({
        inlineData: {
          mimeType: cleanMime,
          data: stripped
        }
      });
    }
  }

  parts.push({ text: buildGeminiPrompt(payload) });

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(
    apiKey.trim()
  )}`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 14000);

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: {
              riskLevel: { type: 'STRING', enum: ['Safe', 'Caution', 'High Risk'] },
              confidence: { type: 'INTEGER' },
              plainEnglishReason: { type: 'STRING' },
              detectedHookTactics: {
                type: 'ARRAY',
                items: { type: 'STRING' }
              },
              acousticFlags: {
                type: 'ARRAY',
                items: { type: 'STRING' }
              },
              recommendedTrapQuestion: { type: 'STRING' }
            },
            required: [
              'riskLevel',
              'confidence',
              'plainEnglishReason',
              'detectedHookTactics',
              'acousticFlags',
              'recommendedTrapQuestion'
            ]
          }
        }
      })
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      const fallback = runLocalFallback(payload, `Gemini API returned HTTP ${response.status}`);
      res.statusCode = 200;
      res.end(JSON.stringify(fallback));
      return;
    }

    const data = await response.json();
    const textOutput =
      data &&
      data.candidates &&
      data.candidates[0] &&
      data.candidates[0].content &&
      data.candidates[0].content.parts &&
      data.candidates[0].content.parts[0] &&
      data.candidates[0].content.parts[0].text;

    if (!textOutput) {
      const fallback = runLocalFallback(payload, 'Empty response from Gemini API');
      res.statusCode = 200;
      res.end(JSON.stringify(fallback));
      return;
    }

    const cleanedJson = textOutput
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim();

    const parsed = JSON.parse(cleanedJson);
    const result = sanitizeGeminiResult(parsed, payload);
    res.statusCode = 200;
    res.end(JSON.stringify(result));
  } catch (err) {
    clearTimeout(timeoutId);
    const reason = err && err.name === 'AbortError' ? 'Gemini API request timed out' : 'Gemini API unreachable';
    const fallback = runLocalFallback(payload, reason);
    res.statusCode = 200;
    res.end(JSON.stringify(fallback));
  }
};
