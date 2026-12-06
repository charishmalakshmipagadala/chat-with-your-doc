// File uploads with multer: it reads the multipart/form-data request and puts
// the file on req.file ({ originalname, mimetype, size, buffer }).
import multer from 'multer'

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024 // 20 MB

export const uploadPdf = multer({
  storage: multer.memoryStorage(), // keep it in memory; the route checks it, then saves it
  limits: {
    fileSize: MAX_UPLOAD_BYTES, // counted while the bytes arrive → stops early
    files: 1,
    fields: 5,
  },
  // Decode file names as UTF-8. multer's default is latin1, which would turn
  // "résumé.pdf" into "rÃ©sumÃ©.pdf".
  defParamCharset: 'utf8',
}).single('file') // exactly one file, in the form field named "file"
