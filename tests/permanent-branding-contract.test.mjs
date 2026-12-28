import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')

test('Atlas uses the exact shared Otya artwork and approved palette', () => {
  const dashboard = read('app/dashboard.tsx')
  const layout = read('app/layout.tsx')
  const login = read('app/workspace/otp-sign-in.tsx')
  const inventory = read('app/inventory/page.tsx')
  const css = read('app/globals.css')

  assert.match(dashboard, /src="\/otya-master-icon\.png"/)
  assert.match(dashboard, /alt="Otya"/)
  assert.match(dashboard, /Business operations/)
  assert.doesNotMatch(dashboard, /OTYAPOINT|OtyaPoint/)
  assert.match(layout, /Atlas Web — Staff Management/)
  assert.match(layout, /themeColor: "#08265C"/)
  assert.match(login, /Atlas/)
  assert.match(login, /BUSINESS WORKSPACE/)
  assert.match(login, /src="\/otya-master-icon\.png"/)
  assert.match(layout, /icons:.*otya-master-icon\.png/)
  assert.doesNotMatch(login, /type="password"/)
  assert.match(inventory, /Atlas · Retail operations/)
  assert.match(css, /--accent:#00bdeb/)
  assert.match(css, /--purple:#1677ff/)
  assert.match(css, /--blue:#08265c/)
  assert.doesNotMatch(css, /#a8b8ff|#8c8bff|#75b9ff|#8585fa|#7c3aed/i)
  assert.equal(existsSync('public/otya-app-icon.webp'), true)
  for (const path of ['public/otya-master-icon.png','dashboard/public/otya-master-icon.png','apps/client/assets/brand/otya-master-icon.png']) {
    const bytes = readFileSync(new URL('../' + path, import.meta.url))
    assert.equal(createHash('sha256').update(bytes).digest('hex'), '455e9c381210997752dfd9af15454822ca0253ce3082aff5ed45241e200d4a3b')
  }
  assert.match(read('apps/client/pubspec.yaml'), /assets\/brand\/otya-master-icon\.png/)
  assert.match(read('apps/client/lib/app/otya_brand.dart'), /Image\.asset/)
})
