import type { Category, Service } from '@prisma/client';
import type { Db } from '../database/prisma';
import { AppError, NotFoundError } from '../utils/errors';

export type CategoryInput = { slug: string; name: string; emoji?: string; sortOrder?: number; isActive?: boolean };
export type ServiceInput = {
  code: string;
  name: string;
  description: string;
  emoji?: string;
  presetTables?: boolean;
  presetSchemes?: boolean;
  sortOrder?: number;
  isActive?: boolean;
};

/** Управление каталогом: предметы (категории) и услуги (варианты оформления). */
export class CatalogService {
  constructor(private readonly db: Db) {}

  activeCategories(): Promise<Category[]> {
    return this.db.category.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
  }
  allCategories(): Promise<Category[]> {
    return this.db.category.findMany({ orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
  }
  activeServices(): Promise<Service[]> {
    return this.db.service.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
  }
  allServices(): Promise<Service[]> {
    return this.db.service.findMany({ orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
  }

  async createCategory(input: CategoryInput): Promise<Category> {
    await this.assertUnique(() => this.db.category.findUnique({ where: { slug: input.slug } }), 'Категория с таким slug уже есть');
    return this.db.category.create({ data: input });
  }
  async updateCategory(id: number, input: Partial<CategoryInput>): Promise<Category> {
    if (!(await this.db.category.findUnique({ where: { id } }))) throw new NotFoundError('Категория');
    if (input.slug) {
      const same = await this.db.category.findUnique({ where: { slug: input.slug } });
      if (same && same.id !== id) throw new AppError('Категория с таким slug уже есть', 'DUPLICATE', 409);
    }
    return this.db.category.update({ where: { id }, data: input });
  }
  async deleteCategory(id: number): Promise<void> {
    const used = await this.db.order.count({ where: { categoryId: id } });
    if (used > 0) throw new AppError('Категория используется в заказах — отключите её вместо удаления', 'IN_USE', 409);
    await this.db.category.delete({ where: { id } });
  }

  async createService(input: ServiceInput): Promise<Service> {
    await this.assertUnique(() => this.db.service.findUnique({ where: { code: input.code } }), 'Услуга с таким кодом уже есть');
    return this.db.service.create({ data: input });
  }
  async updateService(id: number, input: Partial<ServiceInput>): Promise<Service> {
    if (!(await this.db.service.findUnique({ where: { id } }))) throw new NotFoundError('Услуга');
    if (input.code) {
      const same = await this.db.service.findUnique({ where: { code: input.code } });
      if (same && same.id !== id) throw new AppError('Услуга с таким кодом уже есть', 'DUPLICATE', 409);
    }
    return this.db.service.update({ where: { id }, data: input });
  }
  async deleteService(id: number): Promise<void> {
    const used = await this.db.order.count({ where: { serviceId: id } });
    if (used > 0) throw new AppError('Услуга используется в заказах — отключите её вместо удаления', 'IN_USE', 409);
    await this.db.service.delete({ where: { id } });
  }

  private async assertUnique(find: () => Promise<unknown>, message: string): Promise<void> {
    if (await find()) throw new AppError(message, 'DUPLICATE', 409);
  }
}
