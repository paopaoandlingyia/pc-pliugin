import { AbstractTool } from './AbstractTool.js'

export class DrawTool extends AbstractTool {
  name = 'draw'
  description = 'Generate an image based on a descriptive text prompt. The prompt should be in English with keywords separated by commas for better results.'

  parameters = {
    type: 'object',
    properties: {
      prompt: {
        type: 'string',
        description: 'A creative and descriptive prompt for image generation. Should be in English, using comma-separated keywords.'
      }
    },
    required: ['prompt']
  }

  func = async function (opts, e) {
    const { prompt } = opts

    if (e.at === e.bot.uin) {
      e.at = null
    }
    e.atBot = false

    try {
      // 1. 【修改点】从新的工具库路径导入 ModelScopeDrawer 类
      //    请确保这个相对路径是正确的。它应该从 DrawTool.js 的位置指向我们新创建的工具文件。
      //    假设 DrawTool.js 在 a-path-to-your/tools/ 目录下
      const { ModelScopeDrawer } = await import('../../example/lib/ModelScopeDrawer.js')
      
      // 2. 实例化绘图工具
      const drawer = new ModelScopeDrawer()

      // 3. 【修改点】构造符合插件格式的消息，使用 #msd 指令头
      e.msg = '#msd ' + prompt
      
      // 4. 调用 drawer.draw(e) 方法
      //    这个方法现在会自己处理所有的回复逻辑（发送初始提示、发送最终图片+信息）
      //    并返回一个结果对象，虽然我们在这里不直接用它，但保留调用是正确的。
      await drawer.draw(e)

      // 5. 因为 drawer.draw() 已经和用户交互完毕，这里只需要返回一个成功的信号给LLM，
      //    告诉它工具已经成功执行，可以继续后续的对话流程。
      return 'draw success, the image has been sent to the user.'

    } catch (err) {
      // 错误处理逻辑保持不变
      logger.error('[DrawTool] execution failed:', err)
      
      // 向用户回复一个友好的错误信息
      await e.reply(`绘图失败了 T_T\n错误原因：${err.message}`)
      
      // 将错误信息抛给LLM，让它知道工具调用失败了，并可以决定如何回应
      throw new Error(`Image generation failed: ${err.message}`)
    }
  }
}
