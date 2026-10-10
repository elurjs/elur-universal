// examples/imgtest — probe ADR-0071 ImageService Linux: remota http,
// data: URI embebida y archivo local en el mismo frame.
import { mountApp } from "../../src/app/mount";
import { ui } from "../../src/ir/ui";

mountApp(ui`
    <column style=${{ flexDirection: "column", padding: 20, gap: 12 }}>
        <text style=${{ fontSize: 13, color: "#8ab4ff" }}>remota http</text>
        <image src="http://localhost:8791/remota.png"
               style=${{ width: 220, height: 120 }}/>
        <text style=${{ fontSize: 13, color: "#8ab4ff" }}>data uri</text>
        <image src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADwAAAA8CAIAAAC1nk4lAAAA3ElEQVR4nO3auw2DQBAE0MN1UZg7sAOX4wIJLEsENuz/xM5Mzu7oBeg4sdzX97habrMLWMLSVWHpqrB0VRJLP17PpMmU3uXDnIRN6W/2wBnYlB5j/KINx6b0f9RYbHjpY85AbGxpCWQUNrC0nDAEG1Vai+fHhpS2sTmx8aQ9YJ5nwaT9LwHzBCTpqFOEbQ6MdOxniGEahnTGPYZ2JoB03kWoanJ36Txm7fzW0tnMqi19pWuY5buaSlcyCzd2lK5nluxtJz2L+XR7L+m5zMcdFv54VRSWrgpLV+WSpTeCEkuGXxFqhwAAAABJRU5ErkJggg=="
               style=${{ width: 220, height: 120 }}/>
        <text style=${{ fontSize: 13, color: "#8ab4ff" }}>local</text>
        <image src="/tmp/imgtest/local.png"
               style=${{ width: 220, height: 120 }}/>
    </column>
`);
