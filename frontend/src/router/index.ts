import { createRouter, createWebHistory } from "vue-router";
import UploadView from "../views/UploadView.vue";
import TasksView from "../views/TasksView.vue";
import ReviewEntryView from "../views/ReviewEntryView.vue";
import SettingsView from "../views/SettingsView.vue";
import ExportView from "../views/ExportView.vue";

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: "/",
      redirect: "/upload"
    },
    {
      path: "/upload",
      name: "upload",
      component: UploadView
    },
    {
      path: "/tasks",
      name: "tasks",
      component: TasksView
    },
    {
      path: "/review/:id",
      name: "review-entry",
      component: ReviewEntryView
    },
    {
      path: "/settings",
      name: "settings",
      component: SettingsView
    },
    {
      path: "/exports",
      name: "exports",
      component: ExportView
    }
  ]
});

export default router;
