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

const ROLE_PROFILES = {
  hospital: {
    trapQuestionHint: 'A real hospital desk can immediately confirm patient chart details and official reception landlines.',
    trapQuestions: [
      'Ask them: What is my relative\'s full legal name and date of birth on your admission record?',
      'Ask them: Which exact hospital name, branch, and treating doctor is handling the case so I can call reception directly?',
      'Ask them: What is the hospital\'s official listed landline and patient admission ID?'
    ],
    calmSteps: [
      {
        title: '1. Do NOT send any deposit or payment.',
        detail: 'Never transfer money via UPI, card, or bank transfer before verifying independently.'
      },
      {
        title: '2. Hang up and call your relative directly.',
        detail: 'Dial your son, daughter, or family member on their saved phone number right now.'
      },
      {
        title: '3. Call the hospital\'s official listed number.',
        detail: 'Look up the hospital\'s public reception number yourself—never call a number given by the caller.'
      }
    ]
  },
  authority: {
    trapQuestionHint: 'Real police, customs, and bank staff never fear independent verification via official public helplines.',
    trapQuestions: [
      'Ask them: What is your full name, official badge or employee ID, and exact station or branch address?',
      'Ask them: What is the official case, FIR, or bank reference number so I can verify on the public helpline?',
      'Ask them: Which supervisor or local branch manager can confirm this when I call the official helpline?'
    ],
    calmSteps: [
      {
        title: '1. Do NOT transfer money or share OTPs.',
        detail: 'Real police, customs, and banks never demand immediate payment or secrecy over a phone call.'
      },
      {
        title: '2. Hang up immediately.',
        detail: 'Ignore threats to stay on the line, keep it secret, or face immediate arrest or account freeze.'
      },
      {
        title: '3. Verify via official published numbers.',
        detail: 'Call your bank\'s official helpline or local police station directly—never call back the caller\'s number.'
      }
    ]
  },
  family: {
    trapQuestionHint: 'A real family member knows shared household memories; an AI clone or scammer will dodge or rush you.',
    trapQuestions: [
      'Ask them: What did we eat together last Sunday?',
      'Ask them: What is our family nickname for your cousin?',
      'Ask them: Where do we keep the spare keys at home?'
    ],
    calmSteps: [
      {
        title: '1. Do NOT transfer money.',
        detail: 'Do not open UPI, GPay, PhonePe, Paytm, or share any OTP.'
      },
      {
        title: '2. Hang up now.',
        detail: 'Ignore threats to "stay on the line" or "keep it secret."'
      },
      {
        title: '3. Call your relative back on their saved number.',
        detail: 'Dial the number saved in your phone contacts, not the caller\'s number.'
      }
    ]
  },
  general: {
    trapQuestionHint: 'Scammers and AI voice bots stall or push harder for money when asked to verify independent details.',
    trapQuestions: [
      'Ask them: What is your full name, exact organization or relationship, and a detail only the real caller would know?',
      'Ask them: Which official branch, hospital desk, or saved family contact can confirm this when I call back independently?',
      'Ask them: Why are you rushing me instead of letting me hang up and verify on my own saved number?'
    ],
    calmSteps: [
      {
        title: '1. Do NOT transfer money or share OTPs.',
        detail: 'Never open UPI, GPay, PhonePe, Paytm, or approve any payment while rushed.'
      },
      {
        title: '2. Hang up immediately.',
        detail: 'Ignore pressure in any language to stay on the line or keep the call secret.'
      },
      {
        title: '3. Verify independently on a saved or official number.',
        detail: 'Call your family member or the official organization directly before taking any action.'
      }
    ]
  }
};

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

function detectCallerRole(transcript) {
  const text = (transcript || '').toLowerCase();
  if (/\b(hospital|doctor|nurse|clinic|icu|surgery|surgeon|operation|admission|ward|insurance|medical|ambulance)\b/i.test(text)) {
    return 'hospital';
  }
  if (/\b(police|cbi|customs|arrest|warrant|courier|parcel|bank|rbi|kyc|account|station|cyber\s*crime)\b/i.test(text)) {
    return 'authority';
  }
  if (/\b(mom|dad|papa|mummy|ma|son|daughter|brother|sister|cousin|uncle|aunt|beta|family)\b/i.test(text)) {
    return 'family';
  }
  return 'general';
}

function getRoleProfile(transcript) {
  return ROLE_PROFILES[detectCallerRole(transcript)];
}

function pickTrapQuestion(transcript) {
  const profile = getRoleProfile(transcript);
  return profile.trapQuestions[0];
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

  const isLiveOngoing = Boolean(payload.isLiveOngoing);
  const totalScore = Math.min(99, hookScore + acousticScore);

  let riskLevel = isLiveOngoing ? 'monitoring' : 'Safe';
  if (
    totalScore >= 58 ||
    (detectedHookTactics.length >= 2 && acousticFlags.length >= 1) ||
    detectedHookTactics.length >= 3 ||
    (acousticFlags.length >= 2 && silenceFloorPct >= 75 && unnaturalPauseCount >= 2)
  ) {
    riskLevel = 'High Risk';
  } else if (totalScore >= 28 || detectedHookTactics.length >= 1 || acousticFlags.length >= 2 || acousticScore >= 24) {
    riskLevel = 'Caution';
  }

  let confidence = 68;
  if (riskLevel === 'High Risk') {
    confidence = Math.min(97, Math.max(82, 70 + Math.round(totalScore * 0.28)));
  } else if (riskLevel === 'Caution') {
    confidence = Math.min(84, Math.max(66, 55 + Math.round(totalScore * 0.4)));
  } else if (riskLevel === 'monitoring') {
    confidence = 75;
  } else {
    confidence = Math.min(94, Math.max(76, 92 - totalScore));
  }

  const role = detectCallerRole(transcript);
  const roleProfile = ROLE_PROFILES[role];

  let plainEnglishReason = isLiveOngoing
    ? 'Listening to the call — no scam pressure or synthetic voice gaps detected yet.'
    : 'Voice rhythm and background sound look natural, with no urgent money or secrecy phrases heard.';

  if (riskLevel === 'High Risk') {
    if (role === 'hospital') {
      plainEnglishReason =
        'The caller is claiming a hospital or medical emergency involving a relative and pressuring for urgent payment or secrecy. Verify directly with your relative and the hospital\'s official desk before sending money.';
    } else if (role === 'authority') {
      plainEnglishReason =
        'The caller is using police, bank, or official authority threats to demand urgent money or secrecy. Real agencies never ask for instant UPI or bank transfers over a phone call.';
    } else if (detectedHookTactics.length > 0 && acousticFlags.length > 0) {
      plainEnglishReason =
        'This call combines classic scam panic words (urgent money, emergency, or secrecy) with robotic pauses and dead-flat background silence seen in AI-generated voice calls.';
    } else if (detectedHookTactics.length > 0) {
      plainEnglishReason =
        'The caller is pushing urgent panic, secrecy, or immediate payment. Stop and verify independently before sending any money.';
    } else {
      plainEnglishReason =
        'The voice audio has unnatural dead silence gaps and flat robotic energy typical of an AI-generated or cloned voice. Verify independently before trusting.';
    }
  } else if (riskLevel === 'Caution') {
    if (role === 'hospital') {
      plainEnglishReason =
        'The caller mentioned a hospital or medical emergency with warning signs in tone or urgency. Call your relative and the hospital\'s official listed desk before paying anything.';
    } else if (role === 'authority') {
      plainEnglishReason =
        'The caller mentioned police, bank, or official claims with suspicious pressure signs. Hang up and verify through the official published helpline.';
    } else {
      plainEnglishReason =
        'Some warning signs were noticed in the voice rhythm or words. Pause and verify the caller\'s identity before sending any money.';
    }
  }

  let currentCallerClaim = isLiveOngoing
    ? 'Listening to the caller — no emergency or payment demand detected yet.'
    : 'No scam demand or suspicious voice artifacts were detected in this recording.';

  let userStanceNow = isLiveOngoing
    ? 'Stay calm and listen — do NOT confirm family names or share personal details yet.'
    : 'You can continue normally, but never share OTPs or send money without confirming.';

  if (riskLevel === 'High Risk' || riskLevel === 'Caution') {
    currentCallerClaim = plainEnglishReason;
    userStanceNow =
      'Do NOT send money, share card numbers, or read out OTPs — ask the verification trap question below or hang up.';
  }

  return {
    riskLevel,
    confidence,
    detectedLanguage: 'Auto-detect unavailable (offline)',
    currentCallerClaim,
    userStanceNow,
    plainEnglishReason,
    verbatimHookQuotes: [],
    detectedHookTactics,
    acousticFlags,
    recommendedTrapQuestion: roleProfile.trapQuestions[0],
    trapQuestions: roleProfile.trapQuestions,
    trapQuestionHint: roleProfile.trapQuestionHint,
    calmSteps: roleProfile.calmSteps,
    runningSummary: plainEnglishReason,
    speakerProfile: String(payload.previousSpeakerProfile || '').trim(),
    engine: 'local-fallback',
    fallbackReason
  };
}

function buildGeminiPrompt(payload) {
  const metrics = payload.metrics || {};
  const transcript = String(payload.transcript || '').trim();
  const source = String(payload.source || 'live-mic');
  const isLiveOngoing = Boolean(payload.isLiveOngoing);
  const previousSummary = String(payload.previousSummary || '').trim();
  const previousSpeakerProfile = String(payload.previousSpeakerProfile || '').trim();
  const activeTrapQuestion = String(payload.activeTrapQuestion || '').trim();
  const highestRiskSeen = String(payload.highestRiskSeen || '').trim();
  const isAlreadyFlagged =
    isLiveOngoing &&
    (highestRiskSeen === 'Caution' ||
      highestRiskSeen === 'High Risk' ||
      highestRiskSeen === 'medium' ||
      highestRiskSeen === 'high');
  const detectedQuotesSoFar = Array.isArray(payload.detectedQuotesSoFar)
    ? payload.detectedQuotesSoFar.map((q) => String(q).trim()).filter(Boolean).slice(0, 6)
    : [];

  return [
    'You are Fraud Shield: Kavach Voice, protecting panicked elderly users worldwide and across India from Stage 02 "The Hook" emergency, impersonation, and AI voice-cloning scams.',
    '',
    'WHOLE-CALL MULTILINGUAL AUDIO ANALYSIS:',
    '- Listen to the ENTIRE cumulative audio clip from start to finish in ANY spoken language, accent, regional dialect, or code-switched mix (Kannada, Tamil, Telugu, Hindi, Hinglish, Marathi, Bengali, English, etc.) without relying on browser speech-to-text.',
    '- Auto-detect the spoken language(s) in detectedLanguage (e.g., "Kannada", "Tamil", "Hinglish", "Hindi", "English").',
    '- Write ALL user-facing JSON fields in clear, calm, plain English.',
    '',
    'TWO-SPEAKER SEPARATION RULE (CRITICAL FOR SPEAKERPHONE CALLS):',
    '- The audio may be a two-way phone call between a Caller and a Receiver (victim/user). Distinguish them using ALL four signals:',
    '  a) Acoustic difference on speakerphone: the Caller typically sounds tinny, compressed, band-limited, or slightly echoey (coming from a phone speaker), whereas the Receiver is closer, louder, and clearer at the microphone.',
    '  b) Role dynamics: the Caller initiates the pretext, urgency, authority claim, or payment/card/OTP demand. The Receiver reacts, hesitates, asks clarifying questions, or echoes details in shock/disbelief (e.g., "Wait, you want my card details?!"). NEVER misattribute a Receiver\'s panicked repetition or skepticism to the Caller.',
    '  c) Trap-question anchor: if activeTrapQuestion is provided below and a speaker asks that question (or a close paraphrase), lock that voice strictly as the Receiver.',
    '  d) Continuity: reuse previousSpeakerProfile across rolling audio windows so speaker identity does not flip mid-call.',
    '- SENSITIVE DIGITS SAFETY RULE: If card numbers, bank details, or OTPs are recited aloud and speaker attribution is ambiguous—or if the Receiver is starting to read them—explicitly flag the immediate danger ("Card/OTP numbers are being spoken on this call — STOP reading them immediately") in plainEnglishReason and userStanceNow instead of mislabeling the Receiver as the Caller.',
    '- NEVER penalize or misread the Receiver\'s panic, crying, gasping, or confusion as scammer urgency.',
    '- Evaluate ONLY the Caller\'s claimed identity, story, situational pressure constraints, and vocal anomalies.',
    '',
    'CRITICAL PERSONA & LIVE-CALL RULES:',
    '- NEVER assume the Caller is always a cloned relative. Identify WHO the Caller actually claims to be (hospital worker/doctor, police/customs/digital arrest officer, parcel/courier agent, bank/KYC staff, or a relative).',
    isLiveOngoing
      ? '- THIS IS AN ONGOING LIVE CALL (isLiveOngoing: true). If only normal greetings or setup have happened so far with no threat, urgency, or payment/data extraction yet, return riskLevel "monitoring" and do NOT guess an early verdict or declare "Safe".'
      : '- THIS IS A COMPLETE / FINAL ANALYSIS (isLiveOngoing: false). Return "Safe", "Caution", or "High Risk".',
    isAlreadyFlagged
      ? '- HIGH-ALERT FOLLOW-UP RULE: A scam risk has ALREADY been flagged on this call. Watch closely for whether the caller is dodging verification/trap questions, escalating threats, getting aggressive or impatient, or demanding card/OTP/UPI details. Reflect any dodging or escalation directly in currentCallerClaim and make userStanceNow firmly urge the user to hang up immediately.'
      : '',
    '- currentCallerClaim: 1 crisp sentence stating exactly what the caller is saying/doing right now (e.g., "Caller claims to be a hospital worker saying your mother had an accident and asking for card details for a procedure.").',
    '- userStanceNow: 1 direct, grounding instruction telling the user what their exact position should be right now (e.g., during early monitoring: "Stay calm and listen — do NOT confirm family names or share personal details yet."; during scam detection: "Do NOT read out your card number or stay pressured — ask the verification trap question below or hang up.").',
    '- plainEnglishReason: 1-2 short, crystal-clear sentences naming who the caller claims to be, who they claim is in danger, and the exact demand.',
    '- verbatimHookQuotes: array of exact short quotes of panic, urgency, impersonation, or payment/card/OTP demands spoken by the Caller (include brief English translation in parentheses if non-English).',
    '- trapQuestions: return ONLY 2 to 3 ultra-sharp, hyper-specific verification questions ordered strictly from highest-impact (#1) to backup (#2/#3), tied directly to the exact claim currently being made on the call (e.g., for a hospital/accident scam, ONLY ask hospital/patient admission/doctor verification questions; for a bank/card/police scam, ONLY ask official callback/branch/badge/reference verification questions). FORBID generic, off-topic, or family-secret questions (like "what is our pet\'s name" or "spare keys") unless the caller is specifically impersonating a close family member.',
    '- recommendedTrapQuestion: MUST equal trapQuestions[0] (the single highest-impact question).',
    '- trapQuestionHint: 1 calm sentence explaining why these questions expose the caller.',
    '- calmSteps: 3 short, direct { title, detail } de-escalation steps tailored specifically to the active constraints of this call (e.g., countering "don\'t hang up", protecting card/OTP details, verifying via saved number or official hospital/1930 helpline).',
    '- runningSummary: concise 1-2 sentence factual state summary for long-call continuity.',
    '- speakerProfile: concise 1-sentence speaker voice map (e.g., "Caller: male voice on phone line demanding payment; Receiver: female close-mic voice questioning caller") so subsequent ticks retain voice identity.',
    '- Ensure confidence is an integer from 0 to 100.',
    '',
    `Source: ${source}`,
    `Live Ongoing: ${isLiveOngoing ? 'true' : 'false'}`,
    previousSummary ? `Previous Call Summary: "${previousSummary}"` : '',
    previousSpeakerProfile ? `Previous Speaker Profile: "${previousSpeakerProfile}"` : '',
    activeTrapQuestion ? `Active Trap Question On Screen: "${activeTrapQuestion}"` : '',
    highestRiskSeen ? `Highest Risk Seen So Far: ${highestRiskSeen}` : '',
    detectedQuotesSoFar.length > 0 ? `Earlier Flagged Quotes: ${detectedQuotesSoFar.join(' | ')}` : '',
    transcript ? `Context Note: "${transcript}"` : 'Audio Source: Analyze raw audio directly.',
    'Measured Web Audio Telemetry:',
    `- Digital Silence Floor: ${Number(metrics.silenceFloorPct || 0)}%`,
    `- Unnatural AI Pause Gaps: ${Number(metrics.unnaturalPauseCount || 0)} (longest: ${Number(metrics.maxPauseGapMs || 0)} ms)`,
    `- Vocal Energy Flatness: ${Number(metrics.energyFlatnessPct || 0)}%`,
    `- Clip Duration: ${Number(metrics.durationSec || 7)} seconds`,
    '',
    'Return valid JSON matching the requested schema.'
  ].filter(Boolean).join('\n');
}

function sanitizeGeminiResult(parsed, payload) {
  const validLevels = ['monitoring', 'Safe', 'Caution', 'High Risk'];
  let riskLevel = validLevels.includes(parsed.riskLevel) ? parsed.riskLevel : 'Caution';
  if (!payload.isLiveOngoing && riskLevel === 'monitoring') {
    riskLevel = 'Safe';
  }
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

  const verbatimHookQuotes = Array.isArray(parsed.verbatimHookQuotes)
    ? parsed.verbatimHookQuotes.map((item) => String(item).trim()).filter(Boolean).slice(0, 6)
    : [];

  const acousticFlags = Array.isArray(parsed.acousticFlags)
    ? parsed.acousticFlags.map((item) => String(item).trim()).filter(Boolean).slice(0, 8)
    : [];

  const fallbackProfile = getRoleProfile(
    `${payload.transcript || ''} ${plainEnglishReason} ${detectedHookTactics.join(' ')}`
  );

  const rawTrapList = Array.isArray(parsed.trapQuestions)
    ? parsed.trapQuestions.map((item) => String(item).trim()).filter(Boolean)
    : [];

  const parsedRec =
    typeof parsed.recommendedTrapQuestion === 'string' && parsed.recommendedTrapQuestion.trim()
      ? parsed.recommendedTrapQuestion.trim()
      : '';

  // Preserve strict highest-impact (#1) -> backup (#2/#3) ordering and cap at 3
  const orderedSeed = rawTrapList.length > 0 ? rawTrapList : parsedRec ? [parsedRec] : [];
  if (parsedRec && !orderedSeed.includes(parsedRec)) {
    orderedSeed.unshift(parsedRec);
  }
  const mergedTrapSet = new Set(orderedSeed);
  const trapQuestions = Array.from(mergedTrapSet).slice(0, 3);
  for (const candidate of fallbackProfile.trapQuestions) {
    if (trapQuestions.length >= 2) break;
    if (!mergedTrapSet.has(candidate)) {
      mergedTrapSet.add(candidate);
      trapQuestions.push(candidate);
    }
  }
  const recommendedTrapQuestion = trapQuestions[0] || fallbackProfile.trapQuestions[0];

  const rawCalmSteps = Array.isArray(parsed.calmSteps)
    ? parsed.calmSteps
        .filter((s) => s && typeof s.title === 'string' && s.title.trim())
        .map((s) => ({
          title: s.title.trim(),
          detail: typeof s.detail === 'string' ? s.detail.trim() : ''
        }))
        .slice(0, 3)
    : [];

  const calmSteps = rawCalmSteps.length === 3 ? rawCalmSteps : fallbackProfile.calmSteps;

  const detectedLanguage =
    typeof parsed.detectedLanguage === 'string' && parsed.detectedLanguage.trim()
      ? parsed.detectedLanguage.trim()
      : 'Detected from audio';

  const trapQuestionHint =
    typeof parsed.trapQuestionHint === 'string' && parsed.trapQuestionHint.trim()
      ? parsed.trapQuestionHint.trim()
      : fallbackProfile.trapQuestionHint;

  const runningSummary =
    typeof parsed.runningSummary === 'string' && parsed.runningSummary.trim()
      ? parsed.runningSummary.trim()
      : plainEnglishReason;

  const currentCallerClaim =
    typeof parsed.currentCallerClaim === 'string' && parsed.currentCallerClaim.trim()
      ? parsed.currentCallerClaim.trim()
      : plainEnglishReason;

  const userStanceNow =
    typeof parsed.userStanceNow === 'string' && parsed.userStanceNow.trim()
      ? parsed.userStanceNow.trim()
      : riskLevel === 'monitoring' || riskLevel === 'Safe'
        ? 'Stay calm and listen — do NOT confirm family names or share personal details yet.'
        : 'Do NOT send money, share card numbers, or read out OTPs — ask the verification trap question below or hang up.';

  const speakerProfile =
    typeof parsed.speakerProfile === 'string' && parsed.speakerProfile.trim()
      ? parsed.speakerProfile.trim()
      : String(payload.previousSpeakerProfile || '').trim();

  return {
    riskLevel,
    confidence,
    detectedLanguage,
    currentCallerClaim,
    userStanceNow,
    plainEnglishReason,
    verbatimHookQuotes,
    detectedHookTactics,
    acousticFlags,
    recommendedTrapQuestion,
    trapQuestions,
    trapQuestionHint,
    calmSteps,
    runningSummary,
    speakerProfile,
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
              riskLevel: { type: 'STRING', enum: ['monitoring', 'Safe', 'Caution', 'High Risk'] },
              confidence: { type: 'INTEGER' },
              detectedLanguage: { type: 'STRING' },
              currentCallerClaim: { type: 'STRING' },
              userStanceNow: { type: 'STRING' },
              plainEnglishReason: { type: 'STRING' },
              verbatimHookQuotes: {
                type: 'ARRAY',
                items: { type: 'STRING' }
              },
              detectedHookTactics: {
                type: 'ARRAY',
                items: { type: 'STRING' }
              },
              acousticFlags: {
                type: 'ARRAY',
                items: { type: 'STRING' }
              },
              recommendedTrapQuestion: { type: 'STRING' },
              trapQuestions: {
                type: 'ARRAY',
                items: { type: 'STRING' }
              },
              trapQuestionHint: { type: 'STRING' },
              calmSteps: {
                type: 'ARRAY',
                items: {
                  type: 'OBJECT',
                  properties: {
                    title: { type: 'STRING' },
                    detail: { type: 'STRING' }
                  },
                  required: ['title', 'detail']
                }
              },
              runningSummary: { type: 'STRING' },
              speakerProfile: { type: 'STRING' }
            },
            required: [
              'riskLevel',
              'confidence',
              'detectedLanguage',
              'currentCallerClaim',
              'userStanceNow',
              'plainEnglishReason',
              'verbatimHookQuotes',
              'detectedHookTactics',
              'acousticFlags',
              'recommendedTrapQuestion',
              'trapQuestions',
              'trapQuestionHint',
              'calmSteps',
              'runningSummary',
              'speakerProfile'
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
