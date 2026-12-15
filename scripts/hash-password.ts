import bcrypt from 'bcryptjs';

const password = process.argv[2];
if (!password || password.length < 8) {
  console.error('Использование: npm run admin:hash -- "пароль (не короче 8 символов)"');
  process.exit(1);
}
console.log(bcrypt.hashSync(password, 12));
console.error('\nВставьте значение в .env как ADMIN_PASSWORD_HASH (в одинарных кавычках, т.к. хеш содержит $).');
