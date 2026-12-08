'use strict';

function ok(res, data = {}, status = 200) {
  return res.status(status).json({ ok: true, data });
}

function fail(res, code, message, status = 400, details = undefined) {
  const error = { code, message };
  if (details !== undefined) error.details = details;
  return res.status(status).json({ ok: false, error });
}

function asyncHandler(fn) {
  return function wrappedHandler(req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

module.exports = { ok, fail, asyncHandler };
