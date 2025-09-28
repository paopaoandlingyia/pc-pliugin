import { AbstractTool } from './AbstractTool.js'

export class ImageTool extends AbstractTool {
  name = 'image'

  parameters = {
    type: 'object',
    properties: {
      keyword: {
        type: 'string',
        description: '要搜索的图片关键词'
      },
      limit: {
        type: 'number',
        description: '需要的图片数量'
      }
    },
    required: ['keyword']
  }

  description = 'Useful for searching and sending images. Supports multiple images with customizable limit.'

  func = async function (opts, e) {
    let { keyword, limit = 2 } = opts

    try {
      let serpRes = await fetch(`https://serp.ikechan8370.com/image/bing?q=${encodeURIComponent(keyword)}&limit=${limit}`, {
        headers: {
          'X-From-Library': 'ikechan8370'
        }
      })
      serpRes = await serpRes.json()
      
      if (!serpRes.data || serpRes.data.length === 0) {
        return '未找到相关图片，请尝试其他关键词'
      }

      // 生成两种消息格式
      const generateMessages = async (useLocal) => {
        const messages = [`找到 ${serpRes.data.length} 张相关图片：`]
        
        const downloadImage = async (url) => {
          if (!useLocal) {
            try {
              return segment.image(url)
            } catch (err) {
              // 增强错误类型判断
              if ([1200, 1000].includes(err?.error?.retcode)) { // 增加常见错误码
                console.log(`外链下载失败 (${url})，切换到本地下载`)
                return downloadImage(url, true)
              }
              throw err
            }
          }

          try {
            const response = await fetch(url, { timeout: 5000 })
            // 添加响应状态码检查
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            const buffer = await response.arrayBuffer()
            return segment.image(`base64://${Buffer.from(buffer).toString('base64')}`)
          } catch (err) {
            console.error(`本地下载失败: ${url}`, err)
            return null
          }
        }

        // 并行处理（限制并发数）
        const maxConcurrent = 2
        for (let i = 0; i < serpRes.data.length; i += maxConcurrent) {
          const chunk = serpRes.data.slice(i, i + maxConcurrent)
          const results = await Promise.all(chunk.map(async item => {
            return await downloadImage(item.murl)
          }))
          messages.push(...results.filter(Boolean))
        }
        return messages
      }

      try {
        const messages = await generateMessages(false)
        if (messages.length < 2) {
          throw new Error('所有图片下载失败')
        }
        
        // 添加消息发送重试机制
        try {
          await e.reply(messages)
        } catch (sendErr) {
          console.log('消息发送失败，尝试使用本地下载的图片重试')
          const localMessages = await generateMessages(true)
          // 添加本地消息有效性检查
          if (localMessages.length < 2) {
            throw new Error('本地下载的图片也全部失败')
          }
          await e.reply(localMessages)
          // 修正返回统计数
          return `已成功发送 ${localMessages.length - 1} 张与"${keyword}"相关的图片（经过本地重试）`
        }
        
        return `已成功发送 ${messages.length - 1} 张与"${keyword}"相关的图片`
      } catch (err) {
        console.error('图片处理失败:', err)
        return `图片处理失败，错误信息：${err.message}`
      }

    } catch (err) {
      console.error('图片处理失败:', err)
      return `图片处理失败，错误信息：${err.message}`
    }
  }
} 