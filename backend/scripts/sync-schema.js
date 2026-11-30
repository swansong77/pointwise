// The canonical schema is backend/prisma/schema.prisma (the one Prisma, migrations and Docker use).
// This copies it to ../database/schema.prisma so the documentation copy stays current. It used to copy the other way,
// which would have overwritten newer models with an older file.
const fs = require('fs');
const path = require('path');
const src = path.resolve(__dirname, '../prisma/schema.prisma');
const dst = path.resolve(__dirname, '../../database/schema.prisma');
fs.copyFileSync(src, dst);
console.log('synced', src, '->', dst);
