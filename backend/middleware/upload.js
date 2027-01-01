'use strict';

const multer = require('multer');
const config = require('../config');

/**
 * Multer for the upload routes, with the size cap read from the settings on each request.
 * A multer built once at load time kept the cap the server started with, so changing
 * "Largest file to import" in Settings did nothing until a restart.
 */
function withLimit(pick) {
  return (req, res, next) => {
    const upload = multer({
      limits: { fileSize: config.IMPORT_MAX_SIZE_MB * 1024 * 1024 },
      storage: multer.memoryStorage(),
    });
    return pick(upload)(req, res, next);
  };
}

module.exports = {
  single: (field) => withLimit((u) => u.single(field)),
  array: (field, max) => withLimit((u) => u.array(field, max)),
};
