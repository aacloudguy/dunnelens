'use strict';

/**
 * /api/annotations - highlights and notes on the Lens Reading (services/annotations/).
 * Reading them is GET /api/books/:id/annotations (bookRoutes.js), the path bundles carry.
 */

const express = require('express');
const annotationService = require('../services/annotations/annotationService');
const { AnnotationError } = annotationService;

const router = express.Router();

function sendAnnotationError(err, res, next) {
  if (err instanceof AnnotationError) return res.status(err.status).json({ error: err.message });
  return next(err);
}

// POST /api/annotations {bookId, smartChapterId, ranges: [{blockId, start, end, text}], prefix, suffix, colour, font, note}
router.post('/', (req, res, next) => {
  try {
    res.status(201).json({ annotation: annotationService.create(req.body) });
  } catch (err) {
    sendAnnotationError(err, res, next);
  }
});

// PATCH /api/annotations/:id {colour?, font?, note?, ranges?, prefix?, suffix?, smartChapterId?}
router.patch('/:id', (req, res, next) => {
  try {
    res.json({ annotation: annotationService.update(req.params.id, req.body) });
  } catch (err) {
    sendAnnotationError(err, res, next);
  }
});

// DELETE /api/annotations/:id
router.delete('/:id', (req, res, next) => {
  try {
    res.json(annotationService.remove(req.params.id));
  } catch (err) {
    sendAnnotationError(err, res, next);
  }
});

module.exports = router;
module.exports.sendAnnotationError = sendAnnotationError;
