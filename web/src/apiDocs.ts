import SwaggerUI from "swagger-ui-dist/swagger-ui-es-bundle.js";
import "swagger-ui-dist/swagger-ui.css";

SwaggerUI({
  dom_id: "#api-docs",
  url: "/openapi.json",
  deepLinking: true,
  // The default sends the address of this page to an external validator
  validatorUrl: null,
});
