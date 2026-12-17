import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Context, Service } from '@deepseek-ai/cordis';
import { registerHost } from '../../lib/index.js';

// DSH 0.3 resolves webServer on the caller's context when rpc.handle registers the channel.
class Connection extends Service {
  constructor(ctx) { super(ctx, 'connection'); }

  get rpc() {
    const owner = this.ctx;
    return { handle: (channel, handler) => owner.effect(() => {
      const server = owner.get('webServer');
      if (!server) throw new Error('connection: RPC channels require a WebServer');
      return server.register(channel, handler);
    }) };
  }
}

for (const serverFirst of [true, false]) {
  test(`Web 服务在插件${serverFirst ? '之前' : '之后'}启动时均能刷新项目，卸载时注销通道`, async (t) => {
    const ctx = new Context();
    const routes = new Map();
    const server = { register(channel, handler) {
      assert.ok(!routes.has(channel));
      routes.set(channel, handler);
      return () => { routes.delete(channel); };
    } };
    ctx.provide('tools', { register() {} });
    ctx.provide('sessionQuery', {});
    new Connection(ctx);
    if (serverFirst) ctx.provide('webServer', server);
    const listProjects = t.mock.fn(async () => ({ projects: [{ id: 7, name: 'fixture' }] }));
    const plugin = await ctx.plugin({ inject: ['tools'], apply(host) {
      registerHost(host, { accessToken: 'fixture-only' }, { listProjects });
    } });
    try {
      await setImmediate();
      if (!serverFirst) {
        assert.equal(routes.size, 0);
        ctx.provide('webServer', server);
        await setImmediate();
      }
      const dispatch = routes.get('/apifox-docs');
      assert.equal(typeof dispatch, 'function');
      const response = await dispatch('refresh', {}, new AbortController().signal, { principal: { kind: 'owner' } });
      assert.equal(response.value.connected, true);
      assert.equal(response.value.projects[0].id, 7);
      assert.equal(listProjects.mock.callCount(), 1);
    } finally { await plugin.dispose(); }
    assert.equal(routes.size, 0);
  });
}
