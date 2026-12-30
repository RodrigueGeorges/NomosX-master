import { assertPublicationUnlocked, PublicationLockedError } from '@/lib/publication-lock';

const write = (operation: string, args: unknown, hold?: string, model = 'ThinkTankPublication') =>
  () => assertPublicationUnlocked(model, operation, args, { NOMOSX_HOLD_PUBLICATION: hold });

describe('publication lock', () => {
  it.each([
    ['create', { data: { status: 'PUBLISHED' } }],
    ['createMany', { data: [{ status: 'HELD' }, { status: 'PUBLISHED' }] }],
    ['updateMany', { data: { status: { set: 'PUBLISHED' } } }],
    ['upsert', { create: { status: 'HELD' }, update: { status: 'PUBLISHED' } }],
  ])('refuses %s, also when the variable is missing', (op, args) => {
    expect(write(op, args, '1')).toThrow(PublicationLockedError);
    expect(write(op, args)).toThrow(PublicationLockedError);
    expect(write(op, args, '0')).not.toThrow();
  });
  it('lets everything else through', () => {
    expect(write('create', { data: { status: 'HELD' } }, '1')).not.toThrow();
    expect(write('findMany', { where: { status: 'PUBLISHED' } }, '1')).not.toThrow();
    expect(write('create', { data: { status: 'PUBLISHED' } }, '1', 'Brief')).not.toThrow();
  });
});
