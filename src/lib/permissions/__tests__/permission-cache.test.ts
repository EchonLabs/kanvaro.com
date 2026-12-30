import mongoose from 'mongoose';
import {
  getCachedPermissions,
  clearPermissionCache,
  setPermissionCacheEnabled,
  clearPermissionCacheOnWrite,
} from '../permission-cache';
import { PermissionService } from '../permission-service';
import { Permission, Role } from '../permission-definitions';
import { User } from '@/models/User';
import { Project } from '@/models/Project';

jest.mock('@/models/User');
jest.mock('@/models/Project');

function queryOf<T>(value: T) {
  const query: any = {
    then: (resolve: (v: T) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(value).then(resolve, reject),
  };
  for (const method of ['select', 'populate', 'lean', 'sort']) {
    query[method] = jest.fn(() => query);
  }
  return query;
}

describe('permission cache', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setPermissionCacheEnabled(true);
  });

  afterEach(() => {
    jest.useRealTimers();
    setPermissionCacheEnabled(false);
  });

  it('loads once per user while fresh', async () => {
    const load = jest.fn().mockResolvedValue('perms');
    await getCachedPermissions('u1', load);
    await getCachedPermissions('u1', load);
    expect(load).toHaveBeenCalledTimes(1);

    await getCachedPermissions('u2', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('shares one in-flight load between parallel callers', async () => {
    const load = jest.fn().mockResolvedValue('perms');
    await Promise.all([1, 2, 3].map(() => getCachedPermissions('u1', load)));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('reloads after the entry expires', async () => {
    jest.useFakeTimers();
    const load = jest.fn().mockResolvedValue('perms');
    await getCachedPermissions('u1', load);
    jest.advanceTimersByTime(31_000);
    await getCachedPermissions('u1', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('does not cache a failed load', async () => {
    const load = jest
      .fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce('perms');
    await expect(getCachedPermissions('u1', load)).rejects.toThrow('db down');
    await expect(getCachedPermissions('u1', load)).resolves.toBe('perms');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('clearPermissionCache forgets one user or everyone', async () => {
    const load = jest.fn().mockResolvedValue('perms');
    await getCachedPermissions('u1', load);
    await getCachedPermissions('u2', load);

    clearPermissionCache('u1');
    await getCachedPermissions('u1', load);
    await getCachedPermissions('u2', load);
    expect(load).toHaveBeenCalledTimes(3);

    clearPermissionCache();
    await getCachedPermissions('u1', load);
    await getCachedPermissions('u2', load);
    expect(load).toHaveBeenCalledTimes(5);
  });

  it('is bypassed when disabled', async () => {
    setPermissionCacheEnabled(false);
    const load = jest.fn().mockResolvedValue('perms');
    await getCachedPermissions('u1', load);
    await getCachedPermissions('u1', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('registers clearing hooks for every write path on a schema', () => {
    const schema = new mongoose.Schema({ name: String });
    const post = jest.spyOn(schema, 'post');
    clearPermissionCacheOnWrite(schema);

    const hooked = post.mock.calls.flatMap(([ops]) => (Array.isArray(ops) ? ops : [ops]));
    for (const op of [
      'save', 'insertMany', 'bulkWrite', 'deleteOne', 'updateOne', 'updateMany',
      'findOneAndUpdate', 'findOneAndDelete', 'deleteMany', 'replaceOne',
    ]) {
      expect(hooked).toContain(op);
    }
  });

  it('PermissionService builds permissions once across several checks', async () => {
    (User.findById as jest.Mock).mockReturnValue(queryOf({ _id: 'user1', role: Role.ADMIN }));
    (Project.find as jest.Mock).mockReturnValue(queryOf([]));

    await Promise.all([
      PermissionService.hasPermission('user1', Permission.PROJECT_VIEW_ALL),
      PermissionService.hasPermission('user1', Permission.TASK_VIEW_ALL),
    ]);
    await PermissionService.hasAnyPermission('user1', [Permission.TASK_CREATE, Permission.TASK_UPDATE]);

    expect(User.findById).toHaveBeenCalledTimes(1);
    expect(Project.find).toHaveBeenCalledTimes(1);
  });
});
