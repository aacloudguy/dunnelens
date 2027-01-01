'use strict';

/**
 * /api/folders - Library folders (see repositories/folderRepository.js).
 * Moving books in or out of a folder is POST /api/books/move-to-folder (bookRoutes.js).
 */

const express = require('express');
const folderRepository = require('../repositories/folderRepository');
const { FolderError } = require('../repositories/folderRepository');

const router = express.Router();

function sendFolderError(err, res, next) {
  if (err instanceof FolderError) return res.status(err.status).json({ error: err.message });
  return next(err);
}

// GET /api/folders - every folder, A to Z, with its book count
router.get('/', (req, res, next) => {
  try {
    res.json({ folders: folderRepository.list() });
  } catch (err) {
    next(err);
  }
});

// POST /api/folders {name}
router.post('/', (req, res, next) => {
  try {
    res.status(201).json({ folder: folderRepository.create(req.body?.name) });
  } catch (err) {
    sendFolderError(err, res, next);
  }
});

// PATCH /api/folders/:id {name}
router.patch('/:id', (req, res, next) => {
  try {
    res.json({ folder: folderRepository.rename(req.params.id, req.body?.name) });
  } catch (err) {
    sendFolderError(err, res, next);
  }
});

// DELETE /api/folders/:id - the folder's books stay in the Library, unfiled
router.delete('/:id', (req, res, next) => {
  try {
    res.json(folderRepository.remove(req.params.id));
  } catch (err) {
    sendFolderError(err, res, next);
  }
});

module.exports = router;
