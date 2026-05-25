export const PAWA_DIRECTIVES = new Set([
    'if', 'else-if', 'else', 'for-each', 'switch',
    'case', 's-default', 'key', 'mount', 'unmount',
    'ref', 'is-exit', 'pawa-avoid', 's-pawa-avoid'
])

export const PAWA_PRIMITIVES = new Set([
    '$state', 'useInsert', 'runEffect', 'forwardProps',
    'setContext', 'useContext', 'useInnerContext',
    'useServer', 'useAsync', 'useRef', 'useValidateComponent',
    'html', 'RegisterComponent', 'PawaCustomEvent',
    'PluginSystem', 'pawaStartApp', 'stateWatch',
    'keepContext', 'isResume'
])

export const PAWA_MODIFIERS = new Set([
    'prevent', 'stop', 'self', 'not-self', 'once',
    'capture', 'passive', 'exact', 'ctrl', 'alt',
    'shift', 'meta', 'debounce', 'throttle', 'window',
    'enter', 'esc', 'tab', 'space', 'left', 'right',
    'middle', 'wheel-up', 'wheel-down', 'dirty',
    'pristine', 'valid', 'invalid'
])
