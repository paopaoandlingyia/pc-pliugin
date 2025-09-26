export class AbstractTool {
  type = 'function'
  name = ''
  description = ''
  parameters = {
      type: 'object',
      properties: {},
      required: []
  }

  func = async function () {}

  getSchema() {
      return {
          type: this.type,
          function: {
              name: this.name,
              description: this.description,
              parameters: this.parameters
          }
      }
  }

  validateParameters(params) {
      if (this.parameters.required) {
          for (const requiredParam of this.parameters.required) {
              if (!(requiredParam in params)) {
                  throw new Error(`Missing required parameter: ${requiredParam}`);
              }
          }
      }

      for (const [key, value] of Object.entries(params)) {
          const paramSchema = this.parameters.properties[key];
          if (paramSchema && paramSchema.type) {
              const actualType = typeof value;
              if (actualType !== paramSchema.type) {
                  throw new Error(`Parameter ${key} should be ${paramSchema.type}, but got ${actualType}`);
              }
          }
      }

      return true;
  }

  async execute(params, e, toolCallId) {
      try {
          this.validateParameters(params);
          const result = await this.func(params, e);
          return {
              role: 'tool',
              tool_call_id: toolCallId,
              name: this.name,
              content: result
          };
      } catch (error) {
          throw new Error(`Tool execution failed: ${error.message}`);
      }
  }
}