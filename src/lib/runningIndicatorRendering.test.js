import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import postcss from 'postcss'

const styles = postcss.parse(
  readFileSync(new URL('../styles/app-running-indicator.css', import.meta.url), 'utf8')
)
const declaration = (rule, property) => rule?.nodes.find(node => node.prop === property)

test('running bars have the requested thickness while compact folder marks remain legible', () => {
  const base = styles.nodes.find(node => node.selector === '.app-running-indicator')
  const compact = styles.nodes.find(
    node => node.selector === '.app-running-indicator[data-compact]'
  )

  assert.equal(declaration(base, 'height')?.value, '5px')
  assert.equal(declaration(compact, 'height')?.value, '4px')
})
