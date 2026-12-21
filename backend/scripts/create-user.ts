/** npm run create-user -- --role admin --email you@example.com --name "Your Name" [--password ...] */
import { parseArgs } from 'node:util';
import mongoose from 'mongoose';
import { config } from '../src/config.js';
import { connect, Users } from '../src/db/models.js';
import { hashPassword, randomToken } from '../src/lib/crypto.js';

const { values } = parseArgs({
  options: { email: { type: 'string' }, name: { type: 'string' }, role: { type: 'string', default: 'member' }, password: { type: 'string' } },
});
const { email, name, role } = values;
const password = values.password ?? randomToken().slice(0, 16);
if (!email?.includes('@') || !name || (role !== 'admin' && role !== 'member') || password.length < 10) {
  console.error('Usage: npm run create-user -- --role admin|member --email you@example.com --name "Your Name" [--password "at least 10 characters"]');
  process.exit(1);
}
await connect(config.MONGODB_URI);
if (await Users.exists({ email: email.toLowerCase() })) {
  console.error(`${email} already has an account.`);
  process.exitCode = 1;
} else {
  await Users.create({ email, name, role, passwordHash: await hashPassword(password) });
  console.log(`Created ${role} ${email}`);
  if (!values.password) console.log(`Password: ${password}\nIt is shown only once. Change it on the Settings page.`);
}
await mongoose.disconnect();
