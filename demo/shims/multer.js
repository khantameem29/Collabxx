// multer stand-in: files parsed from FormData are saved into the virtual fs.
const fs = require('fs');

class MulterError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function multer({ storage, limits = {} } = {}) {
  const save = (req, f, cb) =>
    storage.filename(req, f, (err, name) => {
      if (err) return cb(err);
      const path = `${storage.destination}/${name}`;
      fs.writeFileSync(path, f.buffer);
      cb(null, { ...f, filename: name, path, destination: storage.destination });
    });
  const tooBig = (f) => limits.fileSize && f.size > limits.fileSize;
  return {
    single: (field) => (req, _res, next) => {
      const f = (req._files || []).find((x) => x.fieldname === field);
      if (!f) return next();
      if (tooBig(f)) return next(new MulterError('LIMIT_FILE_SIZE', 'File too large'));
      save(req, f, (err, saved) => ((req.file = saved), next(err)));
    },
    any: () => (req, _res, next) => {
      const list = req._files || [];
      if (list.some(tooBig)) return next(new MulterError('LIMIT_FILE_SIZE', 'File too large'));
      req.files = [];
      let left = list.length;
      if (!left) return next();
      list.forEach((f) => save(req, f, (err, saved) => { if (saved) req.files.push(saved); if (--left === 0) next(err); }));
    },
  };
}
multer.diskStorage = ({ destination, filename }) => ({ destination, filename });
multer.MulterError = MulterError;
module.exports = multer;
