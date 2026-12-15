// Telegram ID хранится как BigInt; делаем его сериализуемым в JSON (строкой).
(BigInt.prototype as any).toJSON = function () {
  return this.toString();
};
export {};
