/** The smallest MP4 with a play length: a file type box and a movie header. */
export function testMp4(seconds: number): Buffer {
    const box = (type: string, content: Buffer) => {
        const head = Buffer.alloc(8)
        head.writeUInt32BE(content.length + 8)
        head.write(type, 4, 'latin1')
        return Buffer.concat([head, content])
    }
    const header = Buffer.alloc(100)
    header.writeUInt32BE(1000, 12)
    header.writeUInt32BE(Math.round(seconds * 1000), 16)
    return Buffer.concat([
        box('ftyp', Buffer.from('isom\0\0\0\0', 'latin1')),
        box('mdat', Buffer.from([0xff, 0xfe, 0x80])),
        box('moov', box('mvhd', header)),
    ])
}
