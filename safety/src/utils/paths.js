const path = require('path');

// Safety-module data is kept separate from Oscar's existing application database.
const root = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || null;
const DATA_DIR = root ? path.join(path.resolve(root), 'safety') : path.join(__dirname, '..', '..', '..', 'data', 'safety');

module.exports = {
  DATA_DIR,
  BACKUP_DIR: path.join(DATA_DIR, 'backups'),
  persistent: Boolean(root),
};
