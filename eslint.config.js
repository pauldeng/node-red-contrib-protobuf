const js = require('@eslint/js');

const commonGlobals = {
    AbortSignal: 'readonly',
    Buffer: 'readonly',
    __dirname: 'readonly',
    clearTimeout: 'readonly',
    console: 'readonly',
    module: 'readonly',
    process: 'readonly',
    require: 'readonly',
    setTimeout: 'readonly',
};

module.exports = [
    {
        ignores: [
            'coverage/**',
            'node_modules/**',
        ],
    },
    js.configs.recommended,
    {
        files: ['**/*.js'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'commonjs',
            globals: commonGlobals,
        },
        rules: {
            'no-console': 'off',
        },
    },
    {
        // Async style: async/await only. No promise constructor, no .then(), no timers, no callbacks
        // named done. Wait for an event with node:events, or a deadline with AbortSignal.timeout().
        files: ['test/**/*.js', 'scripts/**/*.js'],
        rules: {
            'no-restricted-syntax': ['error',
                { selector: "NewExpression[callee.name='Promise']", message: 'Use async/await and a promise API of Node.js.' },
                { selector: "CallExpression[callee.property.name=/^(then|catch)$/]", message: 'Use async/await.' },
                { selector: "CallExpression[callee.name=/^(setTimeout|setInterval|setImmediate)$/]", message: 'No timers: wait for an event.' },
                { selector: "CallExpression[callee.property.name='waitForTimeout']", message: 'No fixed waits: wait for a condition.' },
                { selector: "Identifier[name='done']", message: 'No callbacks: use async/await.' },
            ],
        },
    },
];
