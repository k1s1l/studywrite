/** Ошибка бизнес-логики с понятным пользователю сообщением. */
export class AppError extends Error {
  constructor(
    message: string,
    public readonly code: string = 'APP_ERROR',
    public readonly httpStatus: number = 400,
  ) {
    super(message);
    this.name = 'AppError';
  }
}
export class NotFoundError extends AppError {
  constructor(what = 'Объект') {
    super(`${what} не найден`, 'NOT_FOUND', 404);
  }
}
