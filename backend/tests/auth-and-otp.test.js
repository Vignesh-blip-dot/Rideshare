const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const otpService = require('../services/otpService');
const authController = require('../controllers/authController');

function response() {
  return {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; },
  };
}

describe('Email authentication', () => {
  it('uses a normalized email address for a login challenge', async (context) => {
    const challenge = context.mock.method(otpService, 'requestOtp', async (args) => {
      assert.deepEqual(args, { channel: 'email', target: 'rider@example.test' });
      return { expiresAt: new Date(Date.now() + 300_000), provider: 'test' };
    });
    const res = response();
    await authController.sendOtp({ body: { email: ' Rider@EXAMPLE.test ' } }, res);
    assert.equal(challenge.mock.callCount(), 1);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.email, 'rider@example.test');
  });

  it('directs a legacy mobile sign-in request to email', async () => {
    await assert.rejects(authController.sendOtp({
      body: { channel: 'phone', phone: '+919000000001' },
    }, response()), { code: 'EMAIL_SIGN_IN_REQUIRED' });
  });
});
