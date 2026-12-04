export default {
    async scheduled(controller) {
        await Bun.sleep(1);
        console.log('scheduled', controller.cron, controller.type, typeof controller.scheduledTime, Object.keys(controller).join());
    },
};
