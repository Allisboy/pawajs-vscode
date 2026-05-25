// src/utils/virtualDocumentBuilder.ts

import { ComponentScope } from './scopeExtractor'

export const buildVirtualDocument = (
    scope: ComponentScope,
    originalText: string
): string => {
    // Import PawaJS types
    const imports = `
import type { State } from 'pawajs'
`
    // Declare all useInsert variables as available in template scope
    const declarations = Object.entries(scope.insertedVars)
        .map(([name, type]) => `declare const ${name}: ${type};`)
        .join('\n')

    // Declare $state variables
    const stateDeclarations = Object.entries(scope.stateVars)
        .map(([name, type]) => `declare const ${name}: ${type};`)
        .join('\n')

    // Extract the actual component file content for context
    // Replace template with declarations so TS server understands scope
    return `
${imports}

// Component scope declarations
${declarations}
${stateDeclarations}

// Placeholder for expression validation
const __expr = () => {
`
}