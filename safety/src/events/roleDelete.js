const antinuke = require('../modules/antinuke');

module.exports = {
  name: 'roleDelete',
  execute(role) {
    antinuke.snapshotRole(role);
  },
};
