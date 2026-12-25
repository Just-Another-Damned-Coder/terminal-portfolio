<script lang='ts'>
    import {Avatar, Title, ThemeSelector, DisplayInfo, Terminal} from "$lib/components";
    import {tableHeightStore} from '$lib/js/constants';
    let tableHeight: number;
    $: if (tableHeight) {
        tableHeightStore.set(tableHeight);
    }

</script>



<div class="column">
    <Title />
    <div class="row" style="margin-bottom: 1%;">
        <Avatar />
        <div class="column">
            <div bind:clientHeight={tableHeight}><DisplayInfo /></div>
            <ThemeSelector />
        </div>
    </div>
</div>

<Terminal />
