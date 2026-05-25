// src/utils/scopeExtractor.ts

export interface ComponentScope {
    name: string
    insertedVars: Record<string, string>  // varName → inferred type
    stateVars: Record<string, string>
    filePath: string
    templateRange: { start: number; end: number }
}

export const extractComponentScope = (
    text: string,
    offset: number  // cursor position
): ComponentScope | null => {
    // Find which component function contains the cursor
    const compRegex = /(?:export\s+)?(?:const|let|var|function)\s+([A-Z][A-Za-z0-9_]*)\s*[=\(]/g
    let match
    let currentComp: { name: string; start: number } | null = null

    while ((match = compRegex.exec(text)) !== null) {
        if (match.index <= offset) {
            currentComp = { name: match[1], start: match.index }
        }
    }

    if (!currentComp) return null

    // Extract from currentComp.start to end of function
    const funcBody = text.substring(currentComp.start, currentComp.start + 5000)

    // Extract useInsert variables
    const insertedVars: Record<string, string> = {}
    const useInsertMatch = funcBody.match(/useInsert\s*\(\s*\{([^}]+)\}/)
    if (useInsertMatch) {
        useInsertMatch[1].split(',').forEach(entry => {
            const parts = entry.trim().split(':')
            const varName = parts[0].trim()
            if (varName && !varName.includes('//')) {
                insertedVars[varName] = inferType(varName, funcBody)
            }
        })
    }

    // Extract $state variables
    const stateVars: Record<string, string> = {}
    const stateRegex = /const\s+(\w+)\s*=\s*\$state[<\(]/g
    let stateMatch
    while ((stateMatch = stateRegex.exec(funcBody)) !== null) {
        stateVars[stateMatch[1]] = 'State<any>'
    }

    // Find template range
    const templateMatch = funcBody.match(/html\s*`([\s\S]*?)`/)
    const templateStart = templateMatch
        ? currentComp.start + funcBody.indexOf(templateMatch[0])
        : -1
    const templateEnd = templateMatch
        ? templateStart + templateMatch[0].length
        : -1

    return {
        name: currentComp.name,
        insertedVars,
        stateVars,
        filePath: '',
        templateRange: { start: templateStart, end: templateEnd }
    }
}

const inferType = (varName: string, funcBody: string): string => {
    // $state → State<T>
    const stateMatch = funcBody.match(
        new RegExp(`const\\s+${varName}\\s*=\\s*\\$state<([^>]+)>`)
    )
    if (stateMatch) return `State<${stateMatch[1]}>`

    // () => string getter
    const getterMatch = funcBody.match(
        new RegExp(`const\\s+${varName}\\s*=\\s*\\(\\)\\s*=>`)
    )
    if (getterMatch) return '() => any'

    // Function
    const fnMatch = funcBody.match(
        new RegExp(`const\\s+${varName}\\s*=\\s*(?:async\\s*)?\\(`)
    )
    if (fnMatch) return 'Function'

    return 'any'
}