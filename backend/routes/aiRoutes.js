const express = require('express');
const aiService = require('../services/ai/aiService');
const { publicError } = require('../utils/plainError');

const router = express.Router();

// GET /api/ai/status - provider health & readiness
router.get('/status', async (req, res) => {
  try {
    const status = await aiService.getStatus();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: publicError(err) });
  }
});

// GET /api/ai/activity - what the language model is doing or waiting to do, for the indicator on
// every page (services/ai/modelActivity.js)
router.get('/activity', (req, res) => {
  res.json(require('../services/ai/modelActivity').snapshot());
});

// GET /api/ai/turns - turns taken through DunneTurnstile (services/ai/turnstile.js)
// ?check=1 asks the services again whether they are there.
router.get('/turns', async (req, res) => {
  res.json(await require('../services/ai/turnstile').status({ check: req.query.check === '1' }));
});

// POST /api/ai/turns/resume - go on after the owner of a shared computer stopped DunneLens there
router.post('/turns/resume', async (req, res) => {
  const turnstile = require('../services/ai/turnstile');
  turnstile.resume();
  res.json(await turnstile.status());
});

// POST /api/ai/turns/pair { code } - add this device to the language model's computer with a
// 12-digit code its owner made there. A refusal is a 400 with words for the user and its `kind`.
router.post('/turns/pair', async (req, res) => {
  try {
    res.json(await require('../services/ai/turnstile').pair(req.body?.code));
  } catch (err) {
    if (err.code !== 'PAIR_REFUSED') throw err;
    res.status(400).json({ error: err.message, kind: err.kind });
  }
});

// POST /api/ai/mode - switch processing mode (local vs cloud)
router.post('/mode', (req, res) => {
  try {
    const { mode } = req.body;
    if (!mode) {
      return res.status(400).json({ error: 'Processing mode ("local" or "cloud") is required.' });
    }
    const result = aiService.setProcessingMode(mode);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ error: publicError(err) });
  }
});

// POST /api/ai/provider - switch active AI provider (ollama vs gemini)
router.post('/provider', (req, res) => {
  try {
    const { provider } = req.body;
    if (!provider) {
      return res.status(400).json({ error: 'Provider name is required.' });
    }
    aiService.setActiveProvider(provider);
    res.json({
      success: true,
      activeProvider: aiService.activeProviderName,
      activeMode: aiService.activeProviderName === 'ollama' ? 'local' : 'cloud',
    });
  } catch (err) {
    res.status(400).json({ error: publicError(err) });
  }
});

// POST /api/ai/summarize - summarize arbitrary passage
router.post('/summarize', async (req, res) => {
  const { text, title, provider } = req.body;
  if (!text || text.trim() === '') {
    return res.status(400).json({ error: 'No text provided to summarize.' });
  }

  const targetProvider = provider || aiService.activeProviderName;

  try {
    const result = await aiService.summarizeText(text, title, { provider: targetProvider });
    res.json(result);
  } catch (err) {
    res.status(502).json({
      error: publicError(err),
      provider: targetProvider,
    });
  }
});

module.exports = router;
