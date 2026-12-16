import type { OrderStatus } from '@prisma/client';

export const STATUS_LABELS: Record<OrderStatus, string> = {
  AWAITING_CONFIRMATION: 'Ожидает подтверждения',
  AWAITING_FILE_REVIEW: 'Ожидает проверки файла',
  CONFIRMED: 'Подтверждён',
  QUEUED: 'В очереди',
  PROCESSING: 'В обработке',
  AWAITING_RESULT_REVIEW: 'Ожидает проверки результата',
  COMPLETED: 'Выполнен',
  CANCELLED: 'Отменён',
};

export const STATUS_EMOJI: Record<OrderStatus, string> = {
  AWAITING_CONFIRMATION: '🕓',
  AWAITING_FILE_REVIEW: '🔍',
  CONFIRMED: '✅',
  QUEUED: '📋',
  PROCESSING: '✍️',
  AWAITING_RESULT_REVIEW: '🧐',
  COMPLETED: '🎉',
  CANCELLED: '🚫',
};

export const ALL_STATUSES = Object.keys(STATUS_LABELS) as OrderStatus[];

/** Допустимые переходы статусов (машина состояний заказа). */
export const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  AWAITING_CONFIRMATION: ['AWAITING_FILE_REVIEW', 'CONFIRMED', 'CANCELLED'],
  AWAITING_FILE_REVIEW: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['QUEUED', 'CANCELLED'],
  QUEUED: ['PROCESSING', 'CONFIRMED', 'CANCELLED'],
  PROCESSING: ['AWAITING_RESULT_REVIEW', 'QUEUED', 'CANCELLED'],
  AWAITING_RESULT_REVIEW: ['COMPLETED', 'PROCESSING'],
  COMPLETED: [],
  CANCELLED: [],
};

/** Клиент может отменить заказ, пока выполнение не началось. */
export const USER_CANCELLABLE: OrderStatus[] = ['AWAITING_CONFIRMATION', 'AWAITING_FILE_REVIEW', 'CONFIRMED', 'QUEUED'];

export const ACTIVE_STATUSES: OrderStatus[] = [
  'AWAITING_CONFIRMATION',
  'AWAITING_FILE_REVIEW',
  'CONFIRMED',
  'QUEUED',
  'PROCESSING',
  'AWAITING_RESULT_REVIEW',
];

export interface PriceLine {
  /** BASE — пакетная цена переписывания; TABLES/SCHEMES/GRAPHS — доплаты; PLAIN — старые заказы до перехода на пакеты */
  code: 'BASE' | 'PLAIN' | 'TABLES' | 'SCHEMES' | 'GRAPHS';
  kind?: 'base' | 'surcharge';
  label: string;
  pages: number;
  unitMinor: number;
  totalMinor: number;
}
export interface PriceBreakdown {
  lines: PriceLine[];
  totalPages: number;
  totalMinor: number;
}
