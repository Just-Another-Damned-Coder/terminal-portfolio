<script lang="ts">
    import {Avatar, Title, ThemeSelector, DisplayInfo, Terminal} from "$lib/components";
    import {tableHeightStore} from '$lib/js/constants';
    let tableHeight: number;
    let showPortfolioNotice = true;
    $: if (tableHeight) {
        tableHeightStore.set(tableHeight);
    }
</script>

{#if showPortfolioNotice}
    <div class="portfolio-notice">
        <a class="portfolio-link" href="/portfolio">
            ↳ Prefer browsing? <strong>Open the visual portfolio →</strong>
        </a>
        <button class="notice-close" type="button" aria-label="Dismiss portfolio notice" on:click={() => showPortfolioNotice = false}>×</button>
    </div>
{/if}

<div class="column">
    <Title />
    <div class="row terminal-header">
        <Avatar />
        <div class="column">
            <div bind:clientHeight={tableHeight}><DisplayInfo /></div>
            <ThemeSelector />
        </div>
    </div>
</div>

<Terminal />

<style>
    .portfolio-notice {
        position: fixed;
        top: 1rem;
        right: 1rem;
        z-index: 20;
        display: flex;
        align-items: stretch;
        border: 2px solid var(--cyan);
        background: var(--cyan);
        color: var(--background);
        font-family: monospace;
        font-size: 0.75rem;
        line-height: 1.3;
    }
    .portfolio-link {
        padding: 0.65rem 0.8rem;
        color: inherit;
        text-decoration: none;
    }
    .notice-close {
        padding: 0 0.65rem;
        border: 0;
        border-left: 2px solid var(--background);
        background: transparent;
        color: inherit;
        font: inherit;
        font-size: 1.2rem;
        cursor: pointer;
    }
    .portfolio-link strong {
        color: inherit;
        white-space: nowrap;
    }
    .portfolio-link:hover,
    .portfolio-link:focus-visible {
        background: var(--background);
        color: var(--cyan);
    }
    .portfolio-link:focus-visible,
    .notice-close:focus-visible {
        outline: 2px solid var(--cyan);
        outline-offset: 2px;
    }
    .notice-close:hover {
        background: var(--background);
        color: var(--cyan);
    }
    .portfolio-link:hover strong,
    .portfolio-link:focus-visible strong {
        color: inherit;
    }
    @media (max-width: 700px) {
        .portfolio-notice {
            position: relative;
            top: auto;
            right: auto;
            display: flex;
            width: fit-content;
            max-width: 100%;
            margin: 0.25rem auto 1rem;
            font-size: 0.7rem;
        }
        .portfolio-link {
            padding: 0.5rem 0.6rem;
        }
        .notice-close {
            min-width: 2.5rem;
        }
        .terminal-header {
            gap: 0.5rem;
            align-items: center;
        }
        .terminal-header :global(.svg-container) {
            flex: 0 1 35%;
            min-width: 0;
        }
        .terminal-header :global(.svg-container svg) {
            max-width: 100%;
            height: auto;
        }
    }
</style>
